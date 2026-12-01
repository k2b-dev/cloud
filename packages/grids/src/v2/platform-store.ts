import { connectRsql, RsqlTransportError } from "@k2b/cloud/services/rsql";
import { HOLD_SECONDS } from "../engine/ddl";
import { unwrap } from "../engine/rsql-store";
import { claimRestore, currentBackup, holdForRestore, releaseRestore } from "../engine/schema-change";
import { type BaseStore, GridsDbError, type Host, type Result, type Statement } from "../engine/store";

/**
 * Budgets of the platform rsql connection for Grids bases: a transaction may run as long as rsql allows one
 * (30 s), a response is at most rsql's own payload ceiling (1 MiB), and an export gets the time Code's exports get.
 */
export const GRIDS_RSQL_BUDGETS = { statementMs: 30_000, resultBytes: 1_048_576, exportMs: 120_000 } as const;

type Database = Awaited<ReturnType<ReturnType<typeof connectRsql>["database"]>>;

/**
 * A base keeps one backup: the state before its latest destructive schema change, under a name of its own per
 * version. The engine removes the one before only after the change that made the new one committed, so for the
 * length of a change a base holds up to three times its size.
 */
const backupOf = (id: string, version: string) => `${id}:backup:${version}`;

/** Transport failures (unreachable, timeout, response over budget) become one Grids code; nothing hangs or leaks. */
const transport = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (error instanceof RsqlTransportError) throw new GridsDbError(error.code, error.code === "rsql_limit" ? "too_large" : "unavailable");
    throw error;
  }
};

/** A base whose namespace is briefly away (a restore swaps it) is unavailable, not a broken statement. */
const present = <T extends { ok: boolean; status?: number }>(result: T): T => {
  if (!result.ok && result.status === 404) throw new GridsDbError("the base is not available right now", "unavailable");
  return result;
};

/** One base = one namespace the platform places by the base id. */
class PlatformBase implements BaseStore {
  constructor(
    readonly name: string,
    private readonly db: Database,
    private readonly host: PlatformHost,
  ) {}
  transaction(statements: Statement[]): Promise<Result[]> {
    return transport(async () => unwrap(present(await this.db.query.transaction(statements)), "unavailable").results as Result[]);
  }
  query(sql: string, params: Statement["params"] = []) {
    return transport(
      async () => (unwrap(present(await this.db.query.run({ sql, params })), "unavailable") as { data: Record<string, unknown>[] }).data,
    );
  }
  exportFile() {
    return transport(async () => new Uint8Array(await unwrap(await this.db.export(), "export").arrayBuffer()));
  }
  /** The backup before a destructive schema change, named by the version it comes before. */
  async duplicate(version: string): Promise<BaseStore> {
    const id = backupOf(this.name, version);
    // A copy an interrupted change left under this name is no backup anyone refers to.
    await this.host.remove(id, { backup: false });
    await transport(async () => unwrap(await this.db.duplicate(id), "unavailable"));
    return this.host.open(id);
  }
}

/** The bytes a base holds in rsql, as its namespace overview reports them (SQL cannot read the page count). */
export async function baseBytes(id: string): Promise<number> {
  const db = await transport(() => connectRsql(GRIDS_RSQL_BUDGETS).database(id));
  const overview = await transport(async () => unwrap(await db.overview.get(), "unavailable"));
  return overview.storage.used_bytes;
}

/** Bases of this app in the installation's shared rsql. `bytes` is a base's storage budget. */
export class PlatformHost implements Host {
  readonly kind = "platform";
  constructor(private readonly bytes: () => Promise<number>) {}
  private database(id: string, signal?: AbortSignal) {
    return transport(() => connectRsql(GRIDS_RSQL_BUDGETS).database(id, { signal }));
  }
  /** `signal` ends every request of the store, for work with a deadline of its own. */
  async open(id: string, signal?: AbortSignal): Promise<BaseStore> {
    return new PlatformBase(id, await this.database(id, signal), this);
  }
  async create(id: string): Promise<BaseStore> {
    const db = await this.database(id);
    const bytes = await this.bytes();
    await transport(async () => unwrap(await db.create(bytes, GRIDS_RSQL_BUDGETS.statementMs), "unavailable"));
    return new PlatformBase(id, db, this);
  }
  /** Import arrives with slice 9; the platform API has no import yet. */
  async importFile(): Promise<BaseStore> {
    throw new GridsDbError("import is not available yet", "unavailable");
  }
  /**
   * Every copy of a base (its backups and what an interrupted change or restore left), complete and in order: the
   * platform records each before it exists and forgets it once it is gone, so nothing is missed and nothing guessed.
   */
  async copies(id: string): Promise<string[]> {
    const handle = connectRsql(GRIDS_RSQL_BUDGETS);
    const all: string[] = [];
    for (let page = await transport(() => handle.objects(`${id}:`)); page.length; ) {
      all.push(...page);
      page = await transport(() => handle.objects(`${id}:`, { after: page.at(-1) }));
    }
    return all;
  }

  /**
   * Keeps one backup: every copy but the one the base's newest change names goes, at most `limit` per call and
   * within `signal`, so a cleanup that missed some catches up on the next. It lists only the first `limit + 1`
   * copies, one of which may be the one it keeps. A base it cannot read keeps everything: never guess.
   */
  async cleanBackups(id: string, opts: { limit?: number; signal?: AbortSignal; paused?: () => Promise<void> } = {}): Promise<void> {
    const limit = opts.limit ?? 20;
    const keep = await currentBackup(await this.open(id, opts.signal));
    await opts.paused?.();
    const first = await transport(() => connectRsql(GRIDS_RSQL_BUDGETS).objects(`${id}:`, { limit: limit + 1, signal: opts.signal }));
    const stale = first.filter((name) => name !== keep).slice(0, limit);
    for (const name of stale) {
      opts.signal?.throwIfAborted();
      await this.remove(name, { backup: false, signal: opts.signal });
    }
  }

  /**
   * Puts the base's backup (the one its newest change names) in its place; the state it replaces becomes the backup
   * of the restore's `version`, so a restore can itself be undone. Base and backup are held first: a write meanwhile
   * is refused ("restoring") in its own transaction, never lost, and the restored base stays held until the restore
   * is recorded. The base is replaced only after that copy exists and the hold is still this restore's; when the
   * backup cannot be copied in, the base gets its state back. The backup it replaced goes with the next cleanup.
   */
  async restore(id: string, token: string, version: number, claim = claimRestore): Promise<string> {
    const base = await this.open(id);
    const slot = await currentBackup(base);
    if (!slot) throw new GridsDbError("the base has no backup", "no_backup");
    const backup = await this.open(slot);
    await backup.query("SELECT 1");
    const target = backupOf(id, `v${version}`);
    await holdForRestore(base, token);
    await holdForRestore(backup, token);
    // The hold is renewed while the copies run; a renewal that fails shows at the claim before the swap.
    const beat = setInterval(() => void claim(base, token).catch(() => undefined), (HOLD_SECONDS * 1000) / 4);
    try {
      await this.copy(id, target);
      // Right before the base goes, the hold must still be this restore's: a lapsed hold may have let a write in
      // after the copy above, so the restore stops here and the base stays as it is.
      if (!(await claim(base, token))) {
        await this.remove(target, { backup: false });
        // Only this restore's own hold goes: the base takes writes again at once, another restore keeps its own.
        for (const store of [base, backup]) await releaseRestore(store, token);
        throw new GridsDbError("the hold on the base lapsed before the swap", "restore_lapsed");
      }
      await this.remove(id, { backup: false });
      try {
        await this.copy(slot, id);
      } catch (error) {
        await this.copy(target, id);
        await releaseRestore(await this.open(id), token);
        throw error;
      }
    } finally {
      clearInterval(beat);
    }
    return target;
  }

  /** Copies the namespace `from` to `to`; a leftover copy under `to` is no copy anyone refers to. */
  private async copy(from: string, to: string) {
    const source = await this.database(from);
    await this.remove(to, { backup: false });
    await transport(async () => unwrap(await source.duplicate(to), "unavailable"));
  }

  /**
   * Removes a base with every copy of it; a namespace already gone counts as removed. Any copy that cannot go fails
   * the whole removal, so the caller keeps the base's entry and tries again.
   */
  async remove(id: string, opts: { backup: boolean; signal?: AbortSignal } = { backup: true }): Promise<void> {
    if (opts.backup) for (const name of await this.copies(id)) await this.remove(name, { backup: false, signal: opts.signal });
    const db = await this.database(id, opts.signal);
    const result = await transport(() => db.remove());
    if (!result.ok && result.status !== 404) unwrap(result, "unavailable");
  }
}
