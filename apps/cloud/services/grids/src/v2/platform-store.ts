import { connectRsql, RsqlCapabilityError, RsqlTransportError } from "@k2b/cloud/services/rsql";
import { searchDdl, searchExpr, searchTriggers } from "../engine/ddl";
import { PAGE_MAX } from "../engine/page";
import { unwrap } from "../engine/rsql-store";
import { parseSchema } from "../engine/schema";
import { currentBackup } from "../engine/schema-change";
import { type BaseStore, GRIDS_QUERY_BYTES, GridsDbError, type Host, type Result, type Statement } from "../engine/store";
import { tableLifetimes } from "../engine/table-lifetimes";
import { RSQL_STATEMENT_MS } from "./create-budget";
import { fileObjects, purgeAttachments } from "./file-objects";
import { withFileSnapshot } from "./file-snapshot";
import { TRANSFER_EXPORT_MS } from "./transfer-contracts";
import type { ContentObject, ContentObjectPage } from "./trash-contracts";

/**
 * Budgets of the platform rsql connection for Grids bases: a transaction may run as long as rsql allows one
 * (30 s), a response is at most rsql's own payload ceiling (1 MiB), and an export gets the time Code's exports get.
 */
export const GRIDS_RSQL_BUDGETS = { statementMs: RSQL_STATEMENT_MS, resultBytes: GRIDS_QUERY_BYTES, exportMs: TRANSFER_EXPORT_MS } as const;

const q = (name: string) => `"${name.replaceAll('"', '""')}"`;

type Database = Awaited<ReturnType<ReturnType<typeof connectRsql>["database"]>>;

/** A backup has a distinct name per schema version. Published copies stay retained until confirmed destruction. */
const backupOf = (id: string, version: string) => `${id}:backup:${version}`;
/** Active base plus unpublished working copies; published history is governed by retention and storage quota. */
export const BASE_OBJECTS_MAX = 3;

/**
 * The object a restore attempt builds for generation `generation`: unique per attempt, so an attempt that lost its
 * lock can never overwrite or remove what another one built. The directory names the one that won.
 */
export const attemptObject = (id: string, generation: number, token: string) => `${id}:g${generation}.${token}`;

/** The generation an object of base `id` belongs to: 0 for the base id and its backups, N for `<id>:g<N>.…` and its backups. */
export const generationIn = (id: string, name: string) => {
  const built = /^:g(\d+)\./.exec(name.slice(id.length));
  return built ? Number(built[1]) : 0;
};

/** Transport failures (unreachable, timeout, response over budget) become one Grids code; nothing hangs or leaks. */
const transport = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (error instanceof RsqlCapabilityError) throw new GridsDbError(error.message, "fts_protection_unavailable");
    if (error instanceof RsqlTransportError) throw new GridsDbError(error.code, error.code === "rsql_limit" ? "too_large" : "unavailable");
    throw error;
  }
};

/** A base whose namespace is briefly away (a restore swaps it) is unavailable, not a broken statement. */
const present = <T extends { ok: boolean; status?: number; error?: { error: string } }>(result: T): T => {
  if (!result.ok && result.error?.error === "quota_exceeded") throw new GridsDbError("The storage quota is exhausted.", "storage_quota");
  if (!result.ok && result.status === 404) throw new GridsDbError("the base is not available right now", "unavailable");
  return result;
};

/** One base = one namespace the platform places by the base id. */
class PlatformBase implements BaseStore {
  readonly objects;
  constructor(
    readonly name: string,
    private readonly db: Database,
    private readonly host: PlatformHost,
    signal?: AbortSignal,
  ) {
    this.objects = fileObjects(
      name,
      async () => {
        const { storage } = await transport(async () => unwrap(present(await db.overview.get()), "unavailable"));
        return storage.quota_bytes - storage.used_bytes;
      },
      signal,
    );
  }
  transaction(statements: Statement[]): Promise<Result[]> {
    return transport(async () => unwrap(present(await this.db.query.transaction(statements)), "unavailable").results as Result[]);
  }
  query(sql: string, params: Statement["params"] = []) {
    return transport(
      async () => (unwrap(present(await this.db.query.run({ sql, params })), "unavailable") as { data: Record<string, unknown>[] }).data,
    );
  }
  async exportFile() {
    const { storage } = await transport(async () => unwrap(present(await this.db.overview.get()), "unavailable"));
    const snapshot = await transport(async () => unwrap(await this.db.export(), "export"));
    if (!snapshot.body) throw new GridsDbError("No snapshot body.", "export");
    return withFileSnapshot(
      snapshot.body,
      storage.quota_bytes,
      this.objects,
      "export",
      async (file) => new Uint8Array(await file.arrayBuffer()),
    );
  }
  /** The backup before a destructive schema change, named by the version it comes before. */
  async duplicate(version: string): Promise<BaseStore> {
    const id = backupOf(this.name, version);
    await this.host.checkCopyQuota(this.name, this.name, id);
    // A copy an interrupted change left under this name is no backup anyone refers to.
    await this.host.remove(id, { backup: false });
    await transport(async () => unwrap(present(await this.db.duplicate(id)), "unavailable"));
    await (await this.host.open(id)).transaction([
      {
        sql: "INSERT INTO grids_meta (key, value) VALUES ('snapshot_at', ?), ('snapshot_of', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        params: [new Date().toISOString(), id],
      },
    ]);
    await this.host.checkCopyQuota(this.name, this.name);
    return this.host.open(id);
  }
}

/**
 * The bytes a base holds in rsql and its own budget, as its namespace overview reports them (SQL cannot read the page
 * count). The budget is the one the base got when it was made: a later change of the setting leaves it alone.
 */
export async function baseUsage(id: string): Promise<{ used: number; quota: number }> {
  const db = await transport(() => connectRsql(GRIDS_RSQL_BUDGETS).database(id));
  const overview = await transport(async () => unwrap(await db.overview.get(), "unavailable"));
  return { used: overview.storage.used_bytes, quota: overview.storage.quota_bytes };
}

/** Retained storage is a logical budget. A generation must fit if restored independently, even when
 * generations share physical S3 keys. Older layouts already include the bytes in the RSQL overview. */
async function retainedFileBytes(db: Database) {
  const result = await transport(async () =>
    unwrap(
      present(
        await db.query.run({
          sql: "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='grids_file_objects') AS installed",
        }),
      ),
      "unavailable",
    ),
  );
  if (!Array.isArray(result.data) || ![0, 1].includes(result.data[0]?.installed))
    throw new GridsDbError("Missing attachment inventory.", "unavailable");
  if (result.data[0].installed === 0) return 0;
  const rows = await transport(async () =>
    unwrap(
      present(
        await db.query.run({
          sql: "SELECT coalesce(sum(size),0) AS bytes FROM grids_file_objects WHERE (SELECT value FROM grids_meta WHERE key='files')='4'",
        }),
      ),
      "unavailable",
    ),
  );
  const bytes = Array.isArray(rows.data) ? Number(rows.data[0]?.bytes) : Number.NaN;
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new GridsDbError("Missing attachment size.", "unavailable");
  return bytes;
}

/** Bytes a backup of this base would reserve. */
export async function baseBytes(id: string) {
  const db = await transport(() => connectRsql(GRIDS_RSQL_BUDGETS).database(id));
  const overview = await transport(async () => unwrap(await db.overview.get(), "unavailable"));
  return overview.storage.used_bytes + (await retainedFileBytes(db));
}

/** Bases of this app in the installation's shared rsql. `bytes` is a base's storage budget. */
export class PlatformHost implements Host {
  readonly kind = "platform";
  readonly externalFiles = true;
  constructor(
    private readonly bytes: () => Promise<number>,
    private readonly signal?: AbortSignal,
    private readonly retainedBytes?: () => Promise<number>,
  ) {}
  private database(id: string, signal?: AbortSignal) {
    return transport(() => connectRsql(GRIDS_RSQL_BUDGETS).database(id, { signal }));
  }
  /** Under the base lock, admit immutable history by bytes, not object count. Pages and I/O share one deadline.
   * A pending schema backup can be replaced. Restore reserves the larger of its source and retiring active copy.
   * Recheck the actual candidate before publishing, so snapshot metadata growth cannot bypass the budget. */
  async checkCopyQuota(current: string, source: string, replacing?: string): Promise<void> {
    if (!this.retainedBytes) return;
    const deadline = AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs);
    const signal = this.signal ? AbortSignal.any([this.signal, deadline]) : deadline;
    const limit = await this.retainedBytes();
    if (!Number.isSafeInteger(limit) || limit <= 0) throw new GridsDbError("The retained storage budget is unavailable.", "unavailable");
    const id = current.split(":")[0]!;
    const used = async (name: string) => {
      const db = await this.database(name, signal);
      const result = await transport(() => db.overview.get());
      if (!result.ok && result.status === 404 && result.error.error === "namespace_not_found") return 0;
      return unwrap(result, "unavailable").storage.used_bytes + (await retainedFileBytes(db));
    };
    let total = replacing ? Math.max(await used(source), await used(current)) : 0;
    const add = async (name: string) => {
      if (signal.aborted) throw new GridsDbError("The retained storage check timed out. Retry the change.", "unavailable");
      if (name !== current && name !== replacing) total += await used(name);
      if (total > limit) throw new GridsDbError("The retained storage quota is exhausted.", "storage_quota");
    };
    await add(id);
    let after: string | undefined;
    for (;;) {
      const page = await transport(() => connectRsql(GRIDS_RSQL_BUDGETS).objects(`${id}:`, { after, limit: 20, signal }));
      for (const name of page) await add(name);
      if (page.length < 20) break;
      after = page.at(-1);
    }
  }
  /** Called under the directory lock before a destructive schema change creates its backup. */
  async hasBackupCapacity(
    id: string,
    object: string,
    version: string,
    signal = AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs),
  ): Promise<boolean> {
    signal.throwIfAborted();
    // Historical objects are published content, not disposable work slots. Only a future restore attempt and
    // this schema attempt can be unpublished under the directory lock. Bound the probe independently of history.
    // duplicate() replaces the pending copy for `version`, so it consumes only the new working slot.
    if (!/^v[1-9][0-9]*$/.test(version)) throw new GridsDbError("invalid backup version", "range");
    const generation = generationIn(id, object);
    const names = await transport(() =>
      connectRsql(GRIDS_RSQL_BUDGETS).objects(`${id}:g${generation + 1}.`, { limit: BASE_OBJECTS_MAX, signal }),
    );
    return names.length + 1 < BASE_OBJECTS_MAX;
  }

  /** Cleanup logs only a bounded listing count; byte accounting belongs to explicit operator inspection. */
  async backupCounts(id: string, current: string, signal: AbortSignal) {
    const listed = await transport(() => connectRsql(GRIDS_RSQL_BUDGETS).objects(id, { limit: 200, signal }));
    return { backupCopies: listed.filter((name) => name !== current).length, backupCopiesComplete: listed.length < 200 };
  }

  /** Bounded operator accounting, using the cleanup listing and deadline; completeness flags distinguish lower bounds. */
  async backupUsage(id: string, current: string, signal: AbortSignal) {
    const listed = await transport(() => connectRsql(GRIDS_RSQL_BUDGETS).objects(id, { limit: 200, signal }));
    const copies = listed.filter((name) => name !== current);
    let bytes = 0;
    let inspected = 0;
    for (const name of copies) {
      try {
        signal.throwIfAborted();
        const db = await this.database(name, signal);
        const overview = await transport(async () => unwrap(await db.overview.get(), "unavailable"));
        bytes += overview.storage.used_bytes + (await retainedFileBytes(db));
        inspected++;
      } catch {
        break;
      }
    }
    return {
      backupCopies: copies.length,
      backupCopiesComplete: listed.length < 200,
      backupBytes: bytes,
      backupBytesComplete: listed.length < 200 && inspected === copies.length,
    };
  }
  /** `signal` ends every request of the store, for work with a deadline of its own. */
  async open(id: string, signal = this.signal): Promise<BaseStore> {
    return new PlatformBase(id, await this.database(id, signal), this, signal);
  }
  async create(id: string): Promise<BaseStore> {
    const db = await this.database(id, this.signal);
    const bytes = await this.bytes();
    await transport(async () => unwrap(await db.create(bytes, GRIDS_RSQL_BUDGETS.statementMs, { ftsSecureDelete: true }), "unavailable"));
    return new PlatformBase(id, db, this, this.signal);
  }
  /** Only the engine's rebuilt SQLite file reaches this fresh, private object. */
  async importFile(
    id: string,
    file: Uint8Array | ReadableStream<Uint8Array>,
    onSearchRows?: (records: number) => Promise<void>,
  ): Promise<BaseStore> {
    const maxBytes = await this.bytes();
    const source =
      file instanceof ReadableStream
        ? file
        : new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(file);
              controller.close();
            },
          });
    return withFileSnapshot(
      source,
      maxBytes,
      fileObjects(id, async () => maxBytes, this.signal),
      "install",
      (snapshot) => this.installDatabase(id, snapshot.stream(), onSearchRows),
      this.signal,
    );
  }

  private async installDatabase(
    id: string,
    body: ReadableStream<Uint8Array>,
    onSearchRows?: (records: number) => Promise<void>,
  ): Promise<BaseStore> {
    try {
      await this.create(id);
      const db = await this.database(id, this.signal);
      await transport(async () => unwrap(await db.import(body), "import"));
      await transport(async () =>
        unwrap(await db.configure(await this.bytes(), GRIDS_RSQL_BUDGETS.statementMs, { ftsSecureDelete: true }), "import"),
      );
      // Rebuild only derived indexes on the unpublished copy. Imported FTS segments have unknown provenance,
      // even in our own exports; a fresh index is protected from its first write. Never edit rsql's residue markers.
      const deadline = AbortSignal.timeout(GRIDS_RSQL_BUDGETS.exportMs);
      const signal = this.signal ? AbortSignal.any([this.signal, deadline]) : deadline;
      const store = await this.open(id, signal);
      const [row] = await store.query("SELECT value FROM grids_meta WHERE key = 'schema'");
      if (typeof row?.value !== "string") throw new GridsDbError("the imported schema is missing", "import");
      let metadata: unknown;
      try {
        metadata = JSON.parse(row.value);
      } catch {
        throw new GridsDbError("the imported schema is unreadable", "import");
      }
      const schema = parseSchema(metadata);
      for (const table of schema.tables) {
        const ddl = searchDdl(table);
        const expression = searchExpr(table);
        if (!ddl || !expression) continue;
        const index = q(`${table.name}_search`);
        const triggers = searchTriggers(table);
        // rsql validates the schema after every DDL statement, including DROP TABLE. Remove dependent triggers
        // first, then restore them in the same transaction so every intermediate schema is valid.
        await store.transaction([
          ...triggers.map((trigger) => ({ sql: `DROP TRIGGER ${q(trigger.name)}` })),
          { sql: `DROP TABLE ${index}` },
          { sql: ddl },
          ...triggers.map(({ sql }) => ({ sql })),
        ]);
        // Walk primary keys, including gaps, without returning user text. Stop at the existing 1 MiB
        // query budget (plus its crossing row), or the engine's 1000-row page ceiling for empty text.
        // The copy stays private throughout: an interrupted install retries from the retained input.
        let after = 0;
        for (;;) {
          const [range] = await store.query(
            `WITH RECURSIVE batch(id, bytes) AS (
              SELECT r.id, length(CAST(${expression("r")} AS BLOB)) FROM ${q(table.name)} r
              WHERE r.id = (SELECT min(id) FROM ${q(table.name)} WHERE id > ?)
              UNION ALL
              SELECT r.id, b.bytes + length(CAST(${expression("r")} AS BLOB)) FROM batch b
              JOIN ${q(table.name)} r ON r.id = (SELECT min(id) FROM ${q(table.name)} WHERE id > b.id)
              WHERE b.bytes < ? LIMIT ${PAGE_MAX}
            ) SELECT max(id) AS last, count(*) AS records FROM batch`,
            [after, GRIDS_QUERY_BYTES],
          );
          if (range?.last === null) break;
          if (typeof range?.last !== "number" || !Number.isSafeInteger(range.last) || range.last <= after)
            throw new GridsDbError("the imported search range is invalid", "import");
          await store.transaction([
            {
              sql: `INSERT INTO ${index}(rowid, body) SELECT r.id, ${expression("r")} FROM ${q(table.name)} r WHERE r.id > ? AND r.id <= ?`,
              params: [after, range.last],
            },
          ]);
          if (onSearchRows) {
            if (typeof range.records !== "number" || !Number.isSafeInteger(range.records) || range.records < 1 || range.records > PAGE_MAX)
              throw new GridsDbError("the imported search count is invalid", "import");
            await onSearchRows(range.records);
          }
          after = range.last;
        }
      }
      await store.transaction([
        {
          sql: "INSERT INTO grids_meta (key, value) VALUES ('snapshot_at', ?), ('snapshot_of', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
          params: [new Date().toISOString(), id],
        },
      ]);
      await this.finishErasure(id, signal);
      return this.open(id);
    } finally {
      if (!body.locked) await body.cancel().catch(() => {});
    }
  }
  /** Bounded names for fixture inspection. Production inventories use contents() with an explicit cursor. */
  async copies(id: string): Promise<string[]> {
    return transport(() => connectRsql(GRIDS_RSQL_BUDGETS).objects(`${id}:`, { limit: 1000, signal: this.signal }));
  }

  /** Under the directory lock, these names cannot have been published: schema versions only increase,
   * and the next generation has not become current. Inspect no published history to find working copies. */
  async unpublishedCopies(id: string, current: { generation: number; object: string }, signal: AbortSignal): Promise<string[]> {
    const store = await this.open(current.object, signal);
    const [head] = await store.query("SELECT json_extract(value,'$.version') AS version FROM grids_meta WHERE key='schema'");
    if (!Number.isSafeInteger(head?.version) || Number(head?.version) < 1) return [];
    const pendingBackup = backupOf(current.object, `v${Number(head!.version) + 1}`);
    const names = await transport(() =>
      connectRsql(GRIDS_RSQL_BUDGETS).objects(`${id}:g${current.generation + 1}.`, { limit: 20, signal }),
    );
    // Exactly one attempt can ever publish a generation. Its siblings cannot have been current.
    if (current.generation > 0) {
      const siblings = await transport(() =>
        connectRsql(GRIDS_RSQL_BUDGETS).objects(`${id}:g${current.generation}.`, { limit: 20, signal }),
      );
      names.push(...siblings.filter((name) => name !== current.object && !name.startsWith(`${current.object}:`)));
    }
    if (await this.exists(pendingBackup, signal)) names.unshift(pendingBackup);
    return names.slice(0, 20);
  }

  /** A future schema attempt may replace this name; delayed explicit removal must never target it. */
  async reusableBackup(current: string, name: string, signal: AbortSignal): Promise<boolean> {
    const suffix = name.slice(current.length);
    if (!name.startsWith(current) || !/^:backup:v[1-9][0-9]*$/.test(suffix)) return false;
    const [head] = await (await this.open(current, signal)).query(
      "SELECT json_extract(value,'$.version') AS version FROM grids_meta WHERE key='schema'",
    );
    return !Number.isSafeInteger(head?.version) || Number(suffix.slice(9)) > Number(head!.version);
  }

  /** Exact bounded existence evidence; unlike open(), this never creates a missing namespace. */
  async exists(object: string, signal?: AbortSignal): Promise<boolean> {
    const names = await transport(() => connectRsql(GRIDS_RSQL_BUDGETS).objects(object, { limit: 1, signal }));
    return names[0] === object;
  }

  /** Placement can survive a successful deletion. Only the namespace's own 404 proves physical absence. */
  async absent(object: string, signal: AbortSignal): Promise<boolean> {
    const db = await this.database(object, signal);
    const result = await transport(() => db.overview.get());
    if (!result.ok && result.status === 404 && result.error.error === "namespace_not_found") return true;
    if (!result.ok) throw new GridsDbError("The namespace absence could not be established.", "unavailable");
    return false;
  }

  /**
   * Finish committed storage cleanup under the authorized erasure's base lock, or on an unpublished import copy
   * owned by its transfer. The caller supplies the deadline; this method grants no erasure authority.
   */
  async finishErasure(id: string, deadline: AbortSignal): Promise<void> {
    const signal = this.signal ? AbortSignal.any([this.signal, deadline]) : deadline;
    const db = await this.database(id, signal);
    await transport(async () => {
      const result = await db.purge();
      if (!result.ok && (result.error.error === "fts_purge_disabled" || result.error.error === "fts_residue"))
        throw new GridsDbError(result.error.message, result.error.error);
      if (!result.ok && result.status === 404) {
        if (result.error.error === "namespace_not_found") throw new GridsDbError("the erasure target no longer exists", "not_found");
        throw new GridsDbError("the storage completion endpoint is unavailable", "unavailable");
      }
      unwrap(result, "unavailable");
    });
  }

  /** Full object inventory under the service's base lock, without accumulating historical copies in memory. */
  async contents(
    id: string,
    createdAt: string,
    input: { after?: string; limit?: number } = {},
    deadline: AbortSignal = AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs),
  ): Promise<ContentObjectPage> {
    const limit = input.limit ?? 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000 || (input.after && !input.after.startsWith(id)))
      throw new GridsDbError("invalid content inventory page", "table_identity");
    const signal = this.signal ? AbortSignal.any([this.signal, deadline]) : deadline;
    signal.throwIfAborted();
    const names = await transport(() => connectRsql(GRIDS_RSQL_BUDGETS).objects(id, { after: input.after, limit, signal }));
    const entries = [];
    for (const object of names) {
      signal.throwIfAborted();
      entries.push(await this.content(object, object === id ? createdAt : null, signal));
    }
    return { entries, next: names.length === limit ? names.at(-1)! : null };
  }

  /** One object selected under the base lock, with the same deadline as its inventory. */
  async content(object: string, originalCreatedAt: string | null, signal: AbortSignal): Promise<ContentObject> {
    const store = await this.open(object, signal);
    const [meta] = await store.query(`SELECT
        (SELECT value FROM grids_meta WHERE key = 'table_lifetimes') AS provenance,
        (SELECT value FROM grids_meta WHERE key = 'snapshot_at') AS snapshot_at,
        (SELECT value FROM grids_meta WHERE key = 'snapshot_of') AS snapshot_of,
        EXISTS (SELECT 1 FROM sqlite_schema WHERE name = 'grids_table_lifetimes' AND type = 'table') AS catalog`);
    return {
      object,
      // The original object was made with its directory. Copies need their own creation stamp.
      createdAt: originalCreatedAt ?? (meta?.snapshot_of === object && typeof meta.snapshot_at === "string" ? meta.snapshot_at : null),
      complete: meta?.provenance === "1" && Boolean(meta.catalog),
      tables: (page?: { after?: string; limit?: number }) =>
        meta?.catalog ? tableLifetimes(store, page) : Promise.resolve({ complete: false, entries: [], next: null }),
    };
  }

  /**
   * Keeps one backup: every copy but the one the base's newest change names goes, at most `limit` per call and
   * within `signal`, so a cleanup that missed some catches up on the next. It inspects at most 200 listed
   * copies and retains retired generations until their drain commits with the directory switch. A base it cannot read keeps everything: never guess.
   */
  async cleanBackups(
    id: string,
    now: () => Promise<{ generation: number; object: string }>,
    opts: { limit?: number; signal?: AbortSignal; paused?: () => Promise<void> } = {},
  ): Promise<void> {
    const limit = opts.limit ?? 20;
    const listed = [id, ...(await transport(() => connectRsql(GRIDS_RSQL_BUDGETS).objects(`${id}:`, { limit: 200, signal: opts.signal })))];
    await opts.paused?.();
    const removable = await this.removable(id, await now(), opts.signal);
    let removed = 0;
    for (const name of listed) {
      if (removed >= limit) break;
      if (!(await removable(name))) continue;
      opts.signal?.throwIfAborted();
      await this.remove(name, { backup: false, signal: opts.signal });
      removed++;
    }
  }

  /** The bounded removal selection; a service can check it and delete that exact selection under its lock. */
  async backupCleanupPlan(
    id: string,
    now: () => Promise<{ generation: number; object: string }>,
    opts: { limit?: number; signal?: AbortSignal; paused?: () => Promise<void> } = {},
  ): Promise<string[]> {
    const limit = opts.limit ?? 20;
    const listed = [id, ...(await transport(() => connectRsql(GRIDS_RSQL_BUDGETS).objects(`${id}:`, { limit: 200, signal: opts.signal })))];
    await opts.paused?.();
    const removable = await this.removable(id, await now(), opts.signal);
    const selected: string[] = [];
    for (const name of listed) {
      if (selected.length >= limit) break;
      if (!(await removable(name))) continue;
      opts.signal?.throwIfAborted();
      selected.push(name);
    }
    return selected;
  }

  /**
   * Which copies of a base may go, judged against `current`, the base as the directory names it right before
   * anything is removed (never an older view): never the current object, never the backup its newest change names,
   * never a copy of a newer generation (a restore building it), and never a retired generation with an uncommitted drain. A lower generation
   * was drained atomically with its switch, even if its cursor acknowledgement was lost.
   */
  async removable(id: string, current: { generation: number; object: string }, signal?: AbortSignal) {
    const keep = await currentBackup(await this.open(current.object, signal));
    return async (name: string): Promise<boolean> => {
      if (name === current.object || name === keep || generationIn(id, name) > current.generation) return false;
      const db = await this.database(name, signal);
      const result = await transport(() =>
        db.query.run({
          sql: `
        SELECT EXISTS(SELECT 1 FROM grids_meta WHERE key = 'retired') AS retired,
          EXISTS(SELECT 1 FROM grids_audit
            WHERE id > coalesce((SELECT CAST(value AS INTEGER) FROM grids_meta WHERE key = 'events_sent'), 0)) AS pending`,
        }),
      );
      if (!result.ok && result.status === 404 && result.error.error === "namespace_not_found") return true;
      const rows = (unwrap(present(result), "unavailable") as { data: { pending: number; retired: number }[] }).data;
      const row = rows[0];
      // A lower retired generation was drained in the transaction that switched the directory. Its cursor
      // acknowledgement may have been lost afterwards; that does not make the committed drain pending again.
      return row !== undefined && (!row.retired || !row.pending || generationIn(id, name) < current.generation);
    };
  }

  /**
   * Builds the object `next` from the backup the object `from` names; answers it. Nothing changes for anyone until
   * the directory switches to it: `from` stays as it is and takes writes.
   */
  async nextGeneration(from: string, next: string): Promise<string> {
    const slot = await currentBackup(await this.open(from));
    if (!slot) throw new GridsDbError("the base has no backup", "no_backup");
    await this.copy(slot, next, from);
    return next;
  }

  /** Copies the namespace `from` to `to`; a leftover copy under `to` is no copy anyone refers to. */
  private async copy(from: string, to: string, current: string) {
    await this.checkCopyQuota(current, from, to);
    const source = await this.database(from);
    await this.remove(to, { backup: false });
    await transport(async () => unwrap(await source.duplicate(to), "unavailable"));
    await (await this.open(to)).transaction([
      {
        sql: "INSERT INTO grids_meta (key, value) VALUES ('snapshot_at', ?), ('snapshot_of', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        params: [new Date().toISOString(), to],
      },
    ]);
    await this.checkCopyQuota(to, from);
  }

  /**
   * Removes a base with every copy of it; a namespace already gone counts as removed. Any copy that cannot go fails
   * the whole removal, so the caller keeps the base's entry and tries again.
   */
  async remove(id: string, opts: { backup: boolean; signal?: AbortSignal } = { backup: true }): Promise<void> {
    if (opts.backup) {
      let after: string | undefined;
      for (;;) {
        const page = await transport(() => connectRsql(GRIDS_RSQL_BUDGETS).objects(`${id}:`, { after, limit: 20, signal: opts.signal }));
        for (const name of page) await this.remove(name, { backup: false, signal: opts.signal });
        if (page.length < 20) break;
        after = page.at(-1);
      }
    }
    const db = await this.database(id, opts.signal);
    const result = await transport(() => db.remove());
    if (!result.ok && !(result.status === 404 && result.error.error === "namespace_not_found")) unwrap(present(result), "unavailable");
  }

  /** A complete keyset walk also covers retired generations, in-progress copies and schema backups. */
  async *attachmentStores(id: string, signal: AbortSignal) {
    let after: string | undefined;
    for (;;) {
      signal.throwIfAborted();
      const names = await transport(() => connectRsql(GRIDS_RSQL_BUDGETS).objects(id, { after, limit: 100, signal }));
      for (const name of names) {
        if (name === id || name.startsWith(`${id}:`)) yield await this.open(name, signal);
      }
      if (names.length < 100) return;
      after = names.at(-1);
    }
  }

  /** One page of a committed base purge; the directory keeps its intent until every object has gone. */
  async purgePage(id: string, signal: AbortSignal): Promise<boolean> {
    const handle = connectRsql(GRIDS_RSQL_BUDGETS);
    // Same page/batch budgets as ordinary backup cleanup, with no accumulation of all historical copies.
    const copies = await transport(() => handle.objects(`${id}:`, { limit: 200, signal }));
    for (const name of copies.slice(0, 20)) await this.remove(name, { backup: false, signal });
    if (copies.length > 20) return false;
    await this.remove(id, { backup: false, signal });
    return purgeAttachments(id, signal);
  }
}
