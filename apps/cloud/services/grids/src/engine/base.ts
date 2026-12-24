import { Database } from "bun:sqlite";
import { open, stat, statfs, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { AuditErasureReceiptSchema } from "./audit-erasure";
import { AuditEventMetadataSchema } from "./audit-event";
import {
  AUDIT_ID,
  bootstrap,
  importChecks,
  metaTables,
  recordIdFloor,
  recordIdGuard,
  retiredGuard,
  scaled,
  schemaGuard,
  searchDdl,
  storedColumns,
  tableDdl,
  tableSupport,
  tableTriggers,
} from "./ddl";
import { type DestructionFence, destructionFenceGuard } from "./destruction-fence";
import { externalizeFiles } from "./file-migration";
import { putVerified, verifiedBlocks } from "./file-objects";
import {
  auditFileRefs,
  copyFiles,
  FILE_CHUNK,
  FILE_HASH,
  type FileInput,
  FileMaintenanceBudgetError,
  type FileMetadata,
  type FileUpload,
  fileCollectionPlan,
  fileHashSql,
  fileIndexes,
  fileInstallGuard,
  fileMaintenancePlan,
  fileTables,
  fileTableTriggers,
  lockImportedFiles,
  maintenanceHashes,
  maintenanceResult,
} from "./files";
import { compute, formulaSql } from "./formula";
import { type BaseSchema, type Field, type ListField, readTime, stored, type Table } from "./model";
import { type OwnOperation, ownStatement } from "./own";
import { checkSchemaGrowth, checkTypeChangeCapacity, parseSchema } from "./schema";
import {
  allSql,
  checkSchemaStatements,
  checkSchemaTransaction,
  SQL_TRANSACTION_STATEMENTS,
  schemaBatches,
  sumSql,
  writeEnvelope,
} from "./schema-sql";
import { type BaseStore, GRIDS_QUERY_BYTES, GridsDbError, type Host, type Statement } from "./store";
import { backfillTableLifetimes, beginTableLifetime, tableLifetimeDdl, tableLifetimeSchemaGuard } from "./table-lifetimes";
import { decodeTrash, type TrashedRow, trashFileRefs, trashInstallGuard, trashTables } from "./trash";

export type Actor = { id: string };
/** Held only by this module: statements Grids writes itself (schema changes, generated DML). */
const GRIDS: unique symbol = Symbol("grids");

const FORBIDDEN = /\b(PRAGMA|ATTACH|DETACH|VACUUM|CREATE|DROP|ALTER|REINDEX|ANALYZE|WITH)\b|grids_|pragma_|sqlite_/i;
// The target is one plain name: no quotes (refused below) and no schema qualifier after it.
const TARGET =
  /^\s*(?:INSERT\s+(?:OR\s+[A-Z]+\s+)?INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+[A-Z]+)?|DELETE\s+FROM)\s+([A-Za-z_]\w*)\b(?!\s*\.)/i;
// The only Grids values a caller may read: the stamps of the running transaction.
const STAMPS = /\(\s*SELECT\s+(?:now|actor)\s+FROM\s+grids_context(?:\s+WHERE\s+id\s*=\s*1)?\s*\)/gi;

/**
 * A caller's statement: one INSERT, UPDATE or DELETE on one of the base's own tables, or a SELECT
 * of them. String literals are blanked first; then quoted identifiers, comments and statement
 * separators are refused outright (Grids builds its own statements and needs none of them), so
 * nothing can hide a second statement, a CTE, a qualified name, a Grids table or a pragma.
 */
function callerStatement(schema: BaseSchema, st: Statement) {
  const sql = st.sql.replace(/'(?:[^']|'')*'/g, "''").replace(STAMPS, "(?)");
  const target = TARGET.exec(sql)?.[1];
  const select = /^\s*SELECT\b/i.test(sql);
  if (/["`\[;]|--|\/\*/.test(sql) || FORBIDDEN.test(sql) || (!select && !schema.tables.some((t) => t.name === target)))
    throw new GridsDbError("statement not allowed", "statement");
}
export type Row = Record<string, unknown>;
const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
// Stamps come from the transaction context, never from parameters.
const NOW = "(SELECT now FROM grids_context WHERE id = 1)";
// Default page size and the platform's pagination cap (paginate()).
const PAGE = 100;
const PAGE_MAX = 1000;
const TRASH_READ =
  "SELECT json_object('table_name', table_name, 'row_id', row_id, 'deletion_id', deletion_id, 'deleted_at', deleted_at, 'deleted_by', deleted_by, 'revision', revision, 'record', record) AS entry FROM grids_trash";
const ACTOR = "(SELECT actor FROM grids_context WHERE id = 1)";

/** Grids-side write path: compute formulas exactly, then let the base enforce every rule. */
export class GridsBase {
  constructor(
    readonly store: BaseStore,
    public schema: BaseSchema,
    private readonly clock: () => string,
  ) {}

  static async create(host: Host, name: string, schema: BaseSchema, clock: () => string) {
    const checked = parseSchema(schema);
    checkSchemaGrowth(checked);
    const batches = schemaBatches(bootstrap(checked, host.externalFiles));
    const store = await host.create(name);
    // A fresh object is not published yet. Bound each turn by rsql's statement and request byte limits;
    // format/schema are the final marker, so an interrupted bootstrap never opens as a usable base.
    for (const batch of batches) await store.transaction(batch);
    return new GridsBase(store, checked, clock);
  }

  /** Open an existing base, including schemas accepted before the current growth limit. */
  static async open(store: BaseStore, clock: () => string) {
    const [row] = await store.query(
      "SELECT value, (SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND name IN ('grids_context_schema', 'grids_context_retired')) = 2 AS guarded, (SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND name GLOB 'grids_*_record_id') AS identities, EXISTS (SELECT 1 FROM grids_meta WHERE key = 'retired') AS retired, (SELECT value FROM grids_meta WHERE key = 'files') AS files, EXISTS (SELECT 1 FROM grids_meta WHERE key = 'file_install') AS file_install, EXISTS (SELECT 1 FROM grids_meta WHERE key = 'trash' AND value = '3') AS trash, EXISTS (SELECT 1 FROM grids_meta WHERE key = 'trash_install') AS trash_install, EXISTS (SELECT 1 FROM grids_meta WHERE key = 'trashed') AS trashed, EXISTS (SELECT 1 FROM grids_meta WHERE key = 'table_lifetimes') AS lifetimes, EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'grids_table_lifetimes_schema') AS lifetime_guard, EXISTS (SELECT 1 FROM grids_meta WHERE key = 'identity_install') AS identity_install FROM grids_meta WHERE key = 'schema'",
    );
    if (!row) throw new GridsDbError("not a Grids base", "not_found");
    if (row.trashed) throw new GridsDbError("the base is in the trash", "trashed");
    // A retired generation is a backup now, or a restore that stopped before the switch: the caller looks again.
    if (row.retired) throw new GridsDbError("the base moved to another generation", "moved");
    // A base made before the guards existed gets them before its first write.
    if (!row.guarded) await store.transaction([{ sql: schemaGuard("IF NOT EXISTS ") }, { sql: retiredGuard("IF NOT EXISTS ") }]);
    let schema = parseSchema(JSON.parse(String(row.value)));
    if (Number(row.identities) !== schema.tables.length) {
      // Older preview files get the same generated guard; the ordinary open remains one read.
      const guards = schema.tables.map((table) => ({ sql: recordIdGuard(table.name, "IF NOT EXISTS ") }));
      // rsql accepts at most 100 statements in one transaction.
      for (const batch of schemaBatches(guards)) await store.transaction(batch);
    }
    schema = (await upgradeFileTables(store, row)) ?? schema;
    if (!row.trash || row.trash_install) {
      // Fence older engine handles throughout the bounded, resumable trigger installation.
      await store.transaction([
        { sql: trashInstallGuard.replace("CREATE TRIGGER ", "CREATE TRIGGER IF NOT EXISTS ") },
        { sql: "INSERT INTO grids_meta (key, value) VALUES ('trash_install', '1') ON CONFLICT (key) DO NOTHING" },
      ]);
      const [current] = await store.query("SELECT value FROM grids_meta WHERE key = 'schema'");
      schema = parseSchema(JSON.parse(String(current?.value)));
      await store.transaction([
        { sql: "DROP TRIGGER IF EXISTS grids_trash_purge" },
        ...trashTables(AUDIT_ID).map((sql) => ({ sql: sql.replace(/^CREATE (TABLE|INDEX|TRIGGER) /, "CREATE $1 IF NOT EXISTS ") })),
      ]);
      for (const t of schema.tables) {
        const changed = tableTriggers(t, schema).filter((tr) =>
          ["record_id", "ins_stamp", "lock_del", "audit_ins", "audit_del"].some((suffix) => tr.name === `grids_${t.name}_${suffix}`),
        );
        await store.transaction(changed.flatMap((tr) => [{ sql: `DROP TRIGGER IF EXISTS ${q(tr.name)}` }, { sql: tr.sql }]));
      }
      let after = "";
      for (;;) {
        const page = await store.query("SELECT deletion_id FROM grids_trash WHERE deletion_id > ? ORDER BY deletion_id LIMIT 1000", [
          after,
        ]);
        if (!page.length) break;
        const last = String(page.at(-1)!.deletion_id);
        await store.transaction([{ sql: trashFileRefs("d.deletion_id > ? AND d.deletion_id <= ?"), params: [after, last] }]);
        after = last;
      }
      await store.transaction([
        { sql: "INSERT INTO grids_meta (key, value) VALUES ('trash', '3') ON CONFLICT (key) DO UPDATE SET value = '3'" },
        { sql: "DELETE FROM grids_meta WHERE key = 'trash_install'" },
      ]);
    }
    if (!row.lifetimes || row.identity_install) {
      await store.transaction([
        { sql: tableLifetimeDdl.at(-1)!.replace("CREATE TRIGGER ", "CREATE TRIGGER IF NOT EXISTS ") },
        { sql: "INSERT INTO grids_meta (key, value) VALUES ('identity_install', '1') ON CONFLICT (key) DO NOTHING" },
      ]);
      await store.transaction(
        tableLifetimeDdl.map((sql) => ({ sql: sql.replace(/^CREATE (TABLE|INDEX|UNIQUE INDEX|TRIGGER) /, "CREATE $1 IF NOT EXISTS ") })),
      );
      await store.transaction([
        backfillTableLifetimes(AUDIT_ID),
        { sql: "INSERT INTO grids_meta (key, value) VALUES ('table_lifetimes', 'partial') ON CONFLICT (key) DO NOTHING" },
        { sql: "DELETE FROM grids_meta WHERE key = 'identity_install'" },
      ]);
      const [current] = await store.query("SELECT value FROM grids_meta WHERE key = 'schema'");
      schema = parseSchema(JSON.parse(String(current?.value)));
    }
    // Existing catalog versions also acquire the mixed-version schema fence.
    if (row.lifetimes && !row.lifetime_guard)
      await store.transaction([{ sql: tableLifetimeSchemaGuard.replace("CREATE TRIGGER ", "CREATE TRIGGER IF NOT EXISTS ") }]);
    if (store.objects && row.files !== "4") await externalizeFiles(store, store.objects);
    return new GridsBase(store, schema, clock);
  }

  table(name: string): Table {
    const t = this.schema.tables.find((x) => x.name === name);
    if (!t) throw new Error(`unknown table ${name}`);
    return t;
  }

  /**
   * SQL from a caller (a Code page, a test, a later API). Only INSERT, UPDATE and DELETE on the
   * base's own tables and plain SELECTs pass; no PRAGMA, no DDL, no statement on grids_ tables.
   */
  async tx(actor: Actor, statements: Statement[]) {
    for (const st of statements) callerStatement(this.schema, st);
    return this.write(GRIDS, actor, statements);
  }

  /**
   * Trusted Grids modules write their own metadata after the service's permission check.
   * Uses the same actor, schema and retired-generation fences as record writes, without
   * adding a record audit entry. Never accept caller-supplied SQL through this internal seam.
   */
  async writeOwn(actor: Actor, operations: OwnOperation[]) {
    if (!operations.length || operations.length > 96) throw new GridsDbError("invalid metadata operation batch", "statement");
    for (const op of operations)
      if (!this.schema.tables.some((table) => table.name === op.table)) throw new GridsDbError(`unknown table ${op.table}`, "not_found");
    return this.write(GRIDS, actor, operations.map(ownStatement));
  }

  /** The permission-aware base service holds its directory lock and records the deletion in Postgres. */
  async markTrashed(actor: Actor, deletionId: string): Promise<void> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(deletionId))
      throw new GridsDbError("invalid base deletion identity", "trash");
    await this.write(GRIDS, actor, [{ sql: "INSERT INTO grids_meta (key, value) VALUES ('trashed', ?)", params: [deletionId] }]);
  }

  /**
   * Every write runs in one transaction that opens and closes the actor context. Grids' own statements only. It
   * names the schema version its statements were built from: after a schema change in between, the base refuses it
   * ("schema_changed") instead of running it against other columns.
   */
  async write(token: typeof GRIDS, actor: Actor, statements: Statement[]) {
    if (token !== GRIDS) throw new GridsDbError("statement not allowed", "statement");
    const results = await this.store.transaction(this.writeStatements(actor, statements));
    return results.slice(2, -2);
  }

  private writeStatements(actor: Actor, statements: Statement[]): Statement[] {
    return writeEnvelope(this.schema.version, actor.id, this.clock(), statements);
  }

  /** Only a fully verified object can acquire a marker. Publication still needs that marker under the write fence. */
  async stageFile(actor: Actor, input: { sha256: string; bytes: Uint8Array; maxBytes: number; signal?: AbortSignal }) {
    const { sha256, bytes, maxBytes, signal } = input;
    signal?.throwIfAborted();
    if (!FILE_HASH.test(sha256) || !Number.isSafeInteger(maxBytes) || maxBytes < bytes.length)
      throw new GridsDbError("Invalid attachment size or digest.", "file");
    const objects = this.store.objects;
    if (!objects) {
      // Portable test and transfer databases have no installation or bucket.
      for (let n = 0; n < Math.max(1, Math.ceil(bytes.length / FILE_CHUNK)); n++) {
        signal?.throwIfAborted();
        await this.stageFileChunk(actor, { sha256, n, bytes: bytes.subarray(n * FILE_CHUNK, (n + 1) * FILE_CHUNK), maxBytes });
      }
      return;
    }
    const room = await objects.available();
    if (!Number.isSafeInteger(room) || room < bytes.length) throw new GridsDbError("No room for this attachment.", "file_budget");
    const id = await putVerified(objects, { sha256, size: bytes.length }, bytes, signal);
    signal?.throwIfAborted();
    await this.write(GRIDS, actor, [
      { sql: "INSERT INTO grids_meta (key, value) VALUES ('file_room', ?)", params: [String(room)] },
      {
        sql: "DELETE FROM grids_file_objects WHERE sha256 = ? AND NOT EXISTS (SELECT 1 FROM grids_files WHERE sha256 = ?)",
        params: [sha256, sha256],
      },
      { sql: "INSERT INTO grids_file_objects (sha256, object_id, size) VALUES (?,?,?)", params: [sha256, id, bytes.length] },
      {
        sql: `INSERT INTO grids_file_uploads (sha256, started_at, started_by, upload_id) VALUES (?, ${NOW}, ${ACTOR}, ?)
        ON CONFLICT(sha256) DO UPDATE SET upload_id=excluded.upload_id, started_at=excluded.started_at, started_by=excluded.started_by`,
        params: [sha256, id],
      },
      { sql: "DELETE FROM grids_meta WHERE key = 'file_room'" },
    ]);
  }

  /** Only portable archives accept embedded blocks. The installed storage contract has no BLOB table. */
  async stageFileChunk(actor: Actor, input: { sha256: string; n: number; bytes: Uint8Array; maxBytes: number }) {
    if (this.store.objects) throw new GridsDbError("Installed bases accept whole objects.", "file");
    if (
      !FILE_HASH.test(input.sha256) ||
      !Number.isSafeInteger(input.maxBytes) ||
      input.maxBytes < 0 ||
      !Number.isSafeInteger(input.n) ||
      input.n < 0 ||
      input.n >= Math.max(1, Math.ceil(input.maxBytes / FILE_CHUNK)) ||
      input.bytes.byteLength > FILE_CHUNK ||
      input.n * FILE_CHUNK + input.bytes.byteLength > input.maxBytes
    )
      throw new GridsDbError("invalid file block", "file");
    await this.write(GRIDS, actor, [
      {
        sql: `INSERT INTO grids_file_uploads (sha256, started_at, started_by, upload_id) VALUES (?, ${NOW}, ${ACTOR}, lower(hex(randomblob(16)))) ON CONFLICT (sha256) DO UPDATE SET upload_id = coalesce(grids_file_uploads.upload_id, excluded.upload_id), started_at = excluded.started_at, started_by = excluded.started_by`,
        params: [input.sha256],
      },
      {
        sql: "INSERT INTO grids_file_chunks (sha256, n, data) VALUES (?, ?, unhex(?)) ON CONFLICT (sha256, n) DO NOTHING",
        params: [input.sha256, input.n, Buffer.from(input.bytes).toString("hex")],
      },
    ]);
  }

  /** Publish metadata only after every block exists. A file's content/metadata stay immutable; new bytes need a new hash. */
  async publishFile(actor: Actor, input: FileInput & { uploadId: string }) {
    if (
      !FILE_HASH.test(input.sha256) ||
      !Number.isSafeInteger(input.size) ||
      input.size < 0 ||
      !/^[0-9a-f]{32}$/.test(input.uploadId) ||
      input.chunks !== Math.max(1, Math.ceil(input.size / FILE_CHUNK))
    )
      throw new GridsDbError("invalid file metadata", "file");
    await this.write(GRIDS, actor, [
      { sql: "INSERT INTO grids_meta (key, value) VALUES ('file_publish', ?)", params: [input.uploadId] },
      {
        sql: `INSERT INTO grids_files (sha256, type, size, chunks, created_at, created_by, claimed_at) VALUES (?, ?, ?, ?, ${NOW}, ${ACTOR}, ${NOW})`,
        params: [input.sha256, input.type, input.size, input.chunks],
      },
      { sql: "DELETE FROM grids_meta WHERE key = 'file_publish'" },
    ]);
  }

  async readFileUpload(sha256: string): Promise<FileUpload | null> {
    if (!FILE_HASH.test(sha256)) throw new GridsDbError("invalid file hash", "file");
    const [row] = await this.store.query(
      "SELECT upload_id, started_at, started_by FROM grids_file_uploads WHERE sha256 = ? AND upload_id IS NOT NULL",
      [sha256],
    );
    return row ? { uploadId: String(row.upload_id), startedAt: String(row.started_at), startedBy: String(row.started_by) } : null;
  }

  /** After verifying the caller may reuse existing bytes, reserve the interval before record save. */
  async claimFile(actor: Actor, sha256: string): Promise<boolean> {
    if (!FILE_HASH.test(sha256)) throw new GridsDbError("invalid file hash", "file");
    const [result] = await this.write(GRIDS, actor, [
      { sql: `UPDATE grids_files SET claimed_at = ${NOW} WHERE sha256 = ?`, params: [sha256] },
    ]);
    return Boolean(result?.changes);
  }

  /** Read published metadata after the service's Base/record/file-field permission check. */
  async readFile(sha256: string): Promise<FileMetadata | null> {
    if (!FILE_HASH.test(sha256)) throw new GridsDbError("invalid file hash", "file");
    const [row] = await this.store.query(
      this.store.objects
        ? "SELECT f.*, o.object_id FROM grids_files f LEFT JOIN grids_file_objects o ON o.sha256=f.sha256 AND o.size=f.size WHERE f.sha256=?"
        : "SELECT * FROM grids_files WHERE sha256 = ?",
      [sha256],
    );
    if (row && this.store.objects && typeof row.object_id !== "string")
      throw new GridsDbError("Missing attachment location.", "file_incomplete");
    return row
      ? {
          sha256,
          ...(typeof row.object_id === "string" ? { objectId: row.object_id } : {}),
          type: String(row.type),
          size: Number(row.size),
          chunks: Number(row.chunks),
          createdAt: String(row.created_at),
          createdBy: String(row.created_by),
          lockedAt: row.locked_at === null ? null : String(row.locked_at),
          lockedBy: row.locked_by === null ? null : String(row.locked_by),
        }
      : null;
  }

  private async objectChunk(sha256: string, n: number, published: boolean) {
    const objects = this.store.objects;
    if (!objects) throw new GridsDbError("No object storage.", "unavailable");
    const [row] = await this.store.query(
      `SELECT object_id, size FROM grids_file_objects o WHERE o.sha256 = ? ${published ? "AND EXISTS (SELECT 1 FROM grids_files f WHERE f.sha256 = o.sha256)" : ""}`,
      [sha256],
    );
    if (!row) return null;
    let index = 0;
    for await (const bytes of verifiedBlocks(objects, String(row.object_id), { sha256, size: Number(row.size) }))
      if (index++ === n) return bytes;
    return null;
  }

  /** One bounded chunk of a published file; unpublished blocks never become a readable file. */
  async readFileChunk(sha256: string, n: number): Promise<Uint8Array | null> {
    if (!FILE_HASH.test(sha256) || !Number.isSafeInteger(n) || n < 0) throw new GridsDbError("invalid file block", "file");
    if (this.store.objects) return this.objectChunk(sha256, n, true);
    const [row] = await this.store.query(
      "SELECT hex(c.data) AS data FROM grids_file_chunks c JOIN grids_files f ON f.sha256 = c.sha256 WHERE c.sha256 = ? AND c.n = ?",
      [sha256, n],
    );
    return row ? new Uint8Array(Buffer.from(String(row.data), "hex")) : null;
  }

  /** Write-authorized upload service verifies the hash of stored blocks before publication. */
  async readStagedFileChunk(sha256: string, n: number): Promise<Uint8Array | null> {
    if (!FILE_HASH.test(sha256) || !Number.isSafeInteger(n) || n < 0) throw new GridsDbError("invalid file block", "file");
    if (this.store.objects) return this.objectChunk(sha256, n, false);
    const [row] = await this.store.query("SELECT hex(data) AS data FROM grids_file_chunks WHERE sha256 = ? AND n = ?", [sha256, n]);
    return row ? new Uint8Array(Buffer.from(String(row.data), "hex")) : null;
  }

  /** Maintenance caller chooses both the expiry cutoff and a byte budget. */
  async sweepStagedFiles(actor: Actor, input: { olderThan: string; maxBytes: number; limit?: number }): Promise<number> {
    const limit = input.limit ?? PAGE;
    const cutoff = this.fileCleanupInput(input.olderThan, input.maxBytes, limit);
    const plan = fileMaintenancePlan(
      `SELECT u.sha256, u.started_at || '|' || u.sha256 AS sort_key, coalesce((SELECT ${this.store.objects ? "size FROM grids_file_objects" : "sum(length(data)) FROM grids_file_chunks"} c WHERE c.sha256 = u.sha256), 0) AS bytes FROM grids_file_uploads u WHERE u.started_at < ? AND NOT EXISTS (SELECT 1 FROM grids_files f WHERE f.sha256 = u.sha256) ORDER BY u.started_at, u.sha256 LIMIT ?`,
      "SELECT * FROM page",
      [cutoff, limit],
      input.maxBytes,
      limit,
    );
    const results = await this.write(GRIDS, actor, [
      plan,
      { sql: `DELETE FROM ${this.store.objects ? "grids_file_objects" : "grids_file_chunks"} WHERE sha256 IN (${maintenanceHashes})` },
      { sql: `DELETE FROM grids_file_uploads WHERE sha256 IN (${maintenanceHashes})` },
      maintenanceResult,
      { sql: "DELETE FROM grids_meta WHERE key = 'file_maintenance'" },
    ]);
    this.fileCleanupBudget(results[3]?.data?.[0]);
    return results[2]?.changes ?? 0;
  }

  /** One header page, with a byte budget and a grace cutoff for publication and dedup claims. */
  async collectUnusedFiles(
    actor: Actor,
    input: { olderThan: string; maxBytes: number; after?: string; limit?: number },
  ): Promise<{ after: string | null; removed: number }> {
    const limit = input.limit ?? PAGE;
    const cutoff = this.fileCleanupInput(input.olderThan, input.maxBytes, limit);
    if (input.after !== undefined && !FILE_HASH.test(input.after)) throw new GridsDbError("invalid file collection cursor", "file");
    const statements = this.writeStatements(
      actor,
      fileCollectionPlan(this.schema.tables, { after: input.after ?? "", limit, cutoff, maxBytes: input.maxBytes }),
    );
    // Include the real context/fence envelope in both statement-count and encoded-byte reservations.
    try {
      checkSchemaTransaction(statements);
    } catch (error) {
      if (!(error instanceof GridsDbError) || error.code !== "schema") throw error;
      throw new GridsDbError(
        "file cleanup for this base exceeds the storage request budget; remove file fields or shorten their names",
        "file_collection_budget",
      );
    }
    const results = (await this.store.transaction(statements)).slice(2, -2);
    const result = results.at(-2)?.data?.[0];
    this.fileCleanupBudget(result);
    return { after: typeof result?.after === "string" ? result.after : null, removed: results.at(-3)?.changes ?? 0 };
  }

  private fileCleanupInput(olderThan: string, maxBytes: number, limit: number) {
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > PAGE_MAX ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 0 ||
      !Number.isFinite(Date.parse(olderThan))
    )
      throw new GridsDbError("invalid file maintenance budget or cutoff", "file");
    return new Date(olderThan).toISOString();
  }

  private fileCleanupBudget(result: Record<string, unknown> | undefined) {
    if (Number(result?.requiredBytes ?? 0) > 0) throw new FileMaintenanceBudgetError(Number(result?.requiredBytes));
  }

  /** Cancelled/failed upload cleanup, one bounded batch for a hash coordinated by the service. Published files are untouched. */
  async discardFileChunks(actor: Actor, input: { sha256: string; limit?: number }): Promise<number> {
    const limit = input.limit ?? PAGE;
    if (!FILE_HASH.test(input.sha256) || !Number.isSafeInteger(limit) || limit < 1 || limit > PAGE_MAX)
      throw new GridsDbError("invalid file cleanup batch", "file");
    if (this.store.objects) {
      const [removed] = await this.write(GRIDS, actor, [
        {
          sql: "DELETE FROM grids_file_objects WHERE sha256=? AND NOT EXISTS (SELECT 1 FROM grids_files WHERE sha256=?)",
          params: [input.sha256, input.sha256],
        },
        {
          sql: "DELETE FROM grids_file_uploads WHERE sha256=? AND NOT EXISTS (SELECT 1 FROM grids_files WHERE sha256=?)",
          params: [input.sha256, input.sha256],
        },
      ]);
      return removed?.changes ?? 0;
    }
    const [result] = await this.write(GRIDS, actor, [
      {
        sql: "DELETE FROM grids_file_chunks WHERE sha256 = ? AND n IN (SELECT n FROM grids_file_chunks WHERE sha256 = ? ORDER BY n LIMIT ?) AND NOT EXISTS (SELECT 1 FROM grids_files WHERE sha256 = ?)",
        params: [input.sha256, input.sha256, limit, input.sha256],
      },
      {
        sql: "DELETE FROM grids_file_uploads WHERE sha256 = ? AND NOT EXISTS (SELECT 1 FROM grids_files WHERE sha256 = ?)",
        params: [input.sha256, input.sha256],
      },
      {
        sql: `INSERT INTO grids_file_uploads (sha256, started_at, started_by, upload_id) SELECT ?, ${NOW}, ${ACTOR}, NULL WHERE EXISTS (SELECT 1 FROM grids_file_chunks WHERE sha256 = ?) AND NOT EXISTS (SELECT 1 FROM grids_files WHERE sha256 = ?)`,
        params: [input.sha256, input.sha256, input.sha256],
      },
    ]);
    return result?.changes ?? 0;
  }

  /** Formula fields, list sub-formulas and Summe fields, in field order. */
  computeRow(t: Table, input: Row): Row {
    return computeRow(t, input);
  }

  private encode(t: Table, row: Row): Row {
    const out: Row = {};
    for (const [k, v] of Object.entries(row)) {
      const f = t.fields.find((x) => x.name === k);
      if (!f || !stored(t, f)) continue;
      checkValue(f, v);
      out[k] = jsonField(f) ? JSON.stringify(v) : f.type === "boolean" && typeof v === "boolean" ? Number(v) : v;
    }
    return out;
  }

  async insert(actor: Actor, table: string, input: Row): Promise<number> {
    const t = this.table(table);
    checkFields(t, input);
    const row = this.encode(t, this.computeRow(t, input));
    const cols = Object.keys(row);
    const [r] = await this.write(GRIDS, actor, [
      {
        // Audit and the restore floor reserve old identities. Allocation and insertion are one statement.
        sql: `INSERT INTO ${q(table)} (${["id", ...cols.map(q), "created_at", "created_by", "updated_at", "updated_by"].join(", ")}) VALUES (${[`(SELECT max(coalesce(max(id), 0), ${recordIdFloor(table)}) + 1 FROM ${q(table)})`, ...cols.map(() => "?"), NOW, ACTOR, NOW, ACTOR].join(", ")}) RETURNING id`,
        params: cols.map((c) => row[c] as string | number | null),
        mode: "query",
      },
    ]);
    return r!.data![0]!.id as number;
  }

  /** SELECT with Summe über Verweis from the side table and read-time formulas as integer SQL. */
  selectSql(table: string): string {
    const t = this.table(table);
    const refsums = t.fields.filter((f) => f.type === "refsum");
    const col = (name: string) => (refsums.some((f) => f.name === name) ? `s.${q(name)}` : `r.${q(name)}`);
    const extra = [
      ...refsums.map((f) => `s.${q(f.name)} AS ${q(f.name)}`),
      ...t.fields.filter((f) => readTime(t, f)).map((f) => `${formulaSql(f, t.fields as (Field | ListField)[], col)} AS ${q(f.name)}`),
    ];
    const join = refsums.length ? ` LEFT JOIN ${q(`grids_sums_${table}`)} s ON s.id = r.id` : "";
    return `SELECT r.*${extra.map((e) => `, ${e}`).join("")} FROM ${q(table)} r${join}`;
  }

  async get(table: string, id: number): Promise<Row | null> {
    const t = this.table(table);
    // rsql divides its SQLite value budget by the result column count. One JSON column keeps a readable
    // record's budget independent of its table width; the store still bounds the complete response.
    const columns = [...storedColumns(t), ...t.fields.filter((f) => f.type === "refsum" || readTime(t, f)).map((f) => f.name)];
    const object = columns.map((name) => `'${name}', r.${q(name)}`).join(", ");
    const [result] = await this.store.query(`SELECT json_object(${object}) AS record FROM (${this.selectSql(table)}) r WHERE r.id = ?`, [
      id,
    ]);
    if (!result) return null;
    const row: Row = JSON.parse(String(result.record));
    for (const f of t.fields) {
      if (jsonField(f)) row[f.name] = JSON.parse(row[f.name] as string);
      else if (f.type === "boolean" && row[f.name] !== null) row[f.name] = row[f.name] === 1;
    }
    return row;
  }

  /**
   * Change fields; with { finalize: true } the same statement also finalises.
   * Options are a separate argument, so no field name is reserved. expectNumber
   * lets a Code page render a document with the number it will get: if another
   * record took that number first, nothing changes and the call fails with
   * "number_changed".
   */
  async update(
    actor: Actor,
    table: string,
    id: number,
    patch: Row,
    opts: { finalize?: boolean; expectNumber?: string; expectRevision?: number } = {},
  ) {
    const t = this.table(table);
    checkFields(t, patch);
    const current = await this.get(table, id);
    if (!current) throw new GridsDbError("not found", "not_found");
    // A screen sends the revision it shows: a record someone changed since is not overwritten.
    if (opts.expectRevision !== undefined && current.revision !== opts.expectRevision)
      throw new GridsDbError("the record changed since it was read", "changed");
    const userFields = Object.fromEntries(t.fields.filter((f) => stored(t, f)).map((f) => [f.name, current[f.name]]));
    const before = this.encode(t, this.computeRow(t, userFields));
    const row = this.encode(t, this.computeRow(t, { ...userFields, ...patch }));
    const seq = t.rules.finalise?.sequenceField;
    // Equal values do not create a revision (or another event for an automation that writes them back).
    const cols = Object.keys(row).filter((c) => {
      if (c === seq || row[c] === before[c]) return false;
      // JSON objects are unordered; list/person array order remains part of the stored value.
      const next = row[c];
      const prev = before[c];
      if (jsonField(t.fields.find((f) => f.name === c)) && typeof next === "string" && typeof prev === "string")
        return !isDeepStrictEqual(JSON.parse(next), JSON.parse(prev));
      return true;
    });
    if (!opts.finalize && cols.length === 0) {
      // Still enter the guarded turn: a stale schema, retired generation or intervening write must refuse this too.
      const [result] = await this.write(GRIDS, actor, [
        { sql: `SELECT revision FROM ${q(table)} WHERE id = ?`, params: [id], mode: "query" },
      ]);
      const now = result!.data![0];
      if (!now) throw new GridsDbError("not found", "not_found");
      if (now.revision !== current.revision) throw new GridsDbError("the record changed since it was read", "changed");
      if (current.state === "final") throw new GridsDbError("the record is finalised", "locked");
      return;
    }
    const set = cols.map((c) => `${q(c)} = ?`);
    const params: (string | number | null)[] = cols.map((c) => row[c] as string | number | null);
    // The row must still be the one this write was computed from (values only Grids computes depend on it).
    let where = "id = ? AND revision = ?";
    const whereParams: (string | number)[] = [id, current.revision as number];
    const next = "(SELECT prefix || printf('%0' || width || 'd', next) FROM grids_sequences WHERE name = ?)";
    const sequence = `${table}.${seq}`;
    if (opts.finalize) {
      if (!seq) throw new GridsDbError("table cannot be finalised", "finalise");
      set.push("state = 'final'", `${q(seq)} = ${next}`, `finalised_by = ${ACTOR}`, `finalised_at = ${NOW}`);
      params.push(sequence);
      if (opts.expectNumber !== undefined) {
        where += ` AND ${next} = ?`;
        whereParams.push(sequence, opts.expectNumber);
      }
    }
    const [r] = await this.write(GRIDS, actor, [
      {
        sql: `UPDATE ${q(table)} SET ${[...set, "revision = revision + 1", `updated_at = ${NOW}`, `updated_by = ${ACTOR}`].join(", ")} WHERE ${where} RETURNING id`,
        params: [...params, ...whereParams],
        mode: "query",
      },
    ]);
    if (r!.data!.length) return;
    const [now] = await this.store.query(`SELECT revision FROM ${q(table)} WHERE id = ?`, [id]);
    if (!now) throw new GridsDbError("not found", "not_found");
    if (now.revision !== current.revision) throw new GridsDbError("the record changed since it was read", "changed");
    throw new GridsDbError("the next number changed", "number_changed");
  }

  /** The number a finalise would take now. */
  async nextNumber(table: string): Promise<string> {
    const seq = this.table(table).rules.finalise?.sequenceField;
    if (!seq) throw new GridsDbError("table cannot be finalised", "finalise");
    const [r] = await this.store.query("SELECT prefix || printf('%0' || width || 'd', next) AS n FROM grids_sequences WHERE name = ?", [
      `${table}.${seq}`,
    ]);
    return r!.n as string;
  }

  /** Deletes a record; with `expectRevision`, only the version a screen showed, else "changed". */
  async delete(actor: Actor, table: string, id: number, opts: { expectRevision?: number } = {}) {
    const guarded = opts.expectRevision !== undefined;
    const [r] = await this.write(GRIDS, actor, [
      {
        sql: `DELETE FROM ${q(table)} WHERE id = ?${guarded ? " AND revision = ?" : ""} RETURNING id`,
        params: guarded ? [id, opts.expectRevision!] : [id],
        mode: "query",
      },
    ]);
    if (r!.data!.length) return;
    const [now] = await this.store.query(`SELECT revision FROM ${q(table)} WHERE id = ?`, [id]);
    throw now ? new GridsDbError("the record changed since it was read", "changed") : new GridsDbError("not found", "not_found");
  }

  async getTrashed(table: string, id: number): Promise<TrashedRow | null> {
    this.table(table);
    const [row] = await this.store.query(`${TRASH_READ} WHERE table_name = ? AND row_id = ?`, [table, id]);
    return row ? decodeTrash(JSON.parse(String(row.entry)), this.schema) : null;
  }

  async listTrashed(table: string, opts: { after?: number; limit?: number } = {}): Promise<TrashedRow[]> {
    this.table(table);
    const after = opts.after ?? 0;
    const limit = opts.limit ?? PAGE;
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > PAGE_MAX)
      throw new GridsDbError("invalid trash page", "range");
    return (await this.store.query(`${TRASH_READ} WHERE table_name = ? AND row_id > ? ORDER BY row_id LIMIT ?`, [table, after, limit])).map(
      (row) => decodeTrash(JSON.parse(String(row.entry)), this.schema),
    );
  }

  /** Count headers only, bounded by the platform pagination cap plus one to detect an inexact total. */
  async countTrashed(table: string): Promise<{ total: number; totalCapped: boolean }> {
    this.table(table);
    const [row] = await this.store.query("SELECT count(*) AS total FROM (SELECT 1 FROM grids_trash WHERE table_name = ? LIMIT ?)", [
      table,
      PAGE_MAX + 1,
    ]);
    const total = Number(row!.total);
    return { total: Math.min(total, PAGE_MAX), totalCapped: total > PAGE_MAX };
  }

  /** Restore a draft through today's input/formula/rule guards, preserving its original identity and creation stamps. */
  async restore(actor: Actor, table: string, id: number, opts: { expectRevision: number }): Promise<void> {
    const saved = await this.getTrashed(table, id);
    if (!saved) throw new GridsDbError("not found", "not_found");
    if (saved.record.revision !== opts.expectRevision) throw new GridsDbError("the record changed since it was read", "changed");
    const t = this.table(table);
    const input: Row = {};
    for (const f of t.fields)
      if (
        stored(t, f) &&
        f.type !== "sequence" &&
        f.type !== "sum" &&
        !("formula" in f && f.formula) &&
        Object.hasOwn(saved.record, f.name)
      )
        input[f.name] = saved.record[f.name];
    const row = this.encode(t, this.computeRow(t, input));
    const cols = Object.keys(row);
    const results = await this.write(GRIDS, actor, [
      {
        sql: "INSERT INTO grids_meta (key, value) SELECT 'trash_restore', deletion_id FROM grids_trash WHERE table_name = ? AND row_id = ? AND revision = ?",
        params: [table, id, opts.expectRevision],
      },
      {
        sql: `INSERT INTO ${q(table)} (id, created_at, created_by, updated_at, updated_by, revision${cols.map((c) => `, ${q(c)}`).join("")}) SELECT row_id, json_extract(record, '$.created_at'), json_extract(record, '$.created_by'), ${NOW}, ${ACTOR}, revision + 1${cols.map(() => ", ?").join("")} FROM grids_trash WHERE table_name = ? AND row_id = ? AND revision = ? RETURNING id`,
        params: [...cols.map((c) => row[c] as string | number | null), table, id, opts.expectRevision],
        mode: "query",
      },
      { sql: "DELETE FROM grids_trash WHERE table_name = ? AND row_id = ? AND revision = ?", params: [table, id, opts.expectRevision] },
      { sql: "DELETE FROM grids_meta WHERE key = 'trash_restore'" },
    ]);
    if (!results[1]!.data!.length) throw new GridsDbError("the trashed record changed meanwhile", "changed");
  }

  /** Internal engine seam; the service holds the base lock and has already checked Manage, Holds and retention. */
  async purge(actor: Actor, table: string, id: number, opts: { expectRevision: number; destruction?: DestructionFence }): Promise<void> {
    this.table(table);
    const guard = opts.destruction ? [destructionFenceGuard(opts.destruction)] : [];
    const results = await this.write(GRIDS, actor, [
      ...guard,
      {
        sql: "INSERT INTO grids_meta (key, value) SELECT 'trash_purge', deletion_id FROM grids_trash WHERE table_name = ? AND row_id = ? AND revision = ?",
        params: [table, id, opts.expectRevision],
      },
      {
        sql: "DELETE FROM grids_trash WHERE table_name = ? AND row_id = ? AND revision = ? RETURNING row_id",
        params: [table, id, opts.expectRevision],
        mode: "query",
      },
      { sql: "DELETE FROM grids_meta WHERE key = 'trash_purge'" },
    ]);
    if (results[guard.length + 1]!.data!.length) return;
    throw new GridsDbError("the trashed record changed meanwhile", (await this.getTrashed(table, id)) ? "changed" : "not_found");
  }

  /** Shorthand for update(…, { finalize: true }). */
  finalise(actor: Actor, table: string, id: number, patch: Row = {}, opts: { expectNumber?: string } = {}) {
    return this.update(actor, table, id, patch, { ...opts, finalize: true });
  }

  /** Correction of a finalised record: a new record that copies the inputs, flips the declared input and points back. */
  async reverse(actor: Actor, table: string, id: number, patch: Row = {}, opts: { expectRevision?: number } = {}): Promise<number> {
    const t = this.table(table);
    const rule = t.rules.reversal;
    if (!rule) throw new GridsDbError("table has no reversal rule", "reversal");
    const original = await this.get(table, id);
    if (!original) throw new GridsDbError("not found", "not_found");
    if (opts.expectRevision !== undefined && original.revision !== opts.expectRevision)
      throw new GridsDbError("the record changed since it was read", "changed");
    const inputs: Row = {};
    for (const f of t.fields)
      if (stored(t, f) && f.type !== "sequence" && f.type !== "sum" && !("formula" in f && f.formula)) inputs[f.name] = original[f.name];
    // Declared plain number fields (e.g. USt, Brutto) are negated; computed ones follow the inverted list.
    for (const n of rule.negate) if (typeof inputs[n] === "number") inputs[n] = -(inputs[n] as number);
    const { list, column } = rule.invert;
    inputs[list] = (original[list] as Row[]).map((l) => ({ ...l, [column]: -(l[column] as number) }));
    return this.insert(actor, table, { ...inputs, ...patch, reverses_id: id });
  }

  /** Stored snapshots in either direction with an exclusive cursor, using grids_audit_row and the platform page cap. */
  async audit(
    table: string,
    id: number,
    opts: { after?: number; before?: number; order?: "oldest" | "newest"; limit?: number; metadata?: boolean } = {},
  ) {
    const newest = opts.order === "newest";
    const cursor = newest ? opts.before : (opts.after ?? 0);
    const limit = opts.limit ?? PAGE;
    if (
      (newest ? opts.after !== undefined : opts.before !== undefined) ||
      (cursor !== undefined && (!Number.isSafeInteger(cursor) || cursor < (newest ? 1 : 0))) ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > PAGE_MAX
    )
      throw new GridsDbError("invalid history page", "range");
    const object = ["id", "at", "actor", "table_name", "row_id", "op", "before", "after"].map((name) => `'${name}', ${q(name)}`).join(", ");
    const metadata = opts.metadata
      ? ", 'event_metadata', json((SELECT value FROM grids_meta WHERE key='audit_event:'||grids_audit.id))"
      : "";
    const rows = await this.store.query(
      `SELECT json_object(${object}${metadata}) AS entry FROM grids_audit WHERE table_name = ? AND row_id = ?${cursor === undefined ? "" : ` AND id ${newest ? "<" : ">"} ?`} ORDER BY id ${newest ? "DESC" : "ASC"} LIMIT ?`,
      [table, id, ...(cursor === undefined ? [] : [cursor]), limit],
    );
    return rows.map((row): Row => JSON.parse(String(row.entry)));
  }
}

/** Formula fields, list sub-formulas and Summe fields, in field order. */
export function computeRow(t: Table, input: Row): Row {
  const row: Row = { ...input };
  for (const f of t.fields) {
    if (f.type === "list") {
      const items = row[f.name] ?? [];
      if (!Array.isArray(items)) throw new GridsDbError(`${f.name} is not a list`, `list_${f.name}`, undefined, { field: f.name });
      row[f.name] = items.map((item: Row, index) => {
        try {
          return computeItem(f.fields, item);
        } catch (e) {
          throw new GridsDbError(`${f.name}: ${(e as Error).message}`, `list_${f.name}`, undefined, { field: f.name, row: index + 1 });
        }
      });
    } else if (f.type === "sum") {
      const items = row[f.list];
      const values = (Array.isArray(items) ? items : []).map((item: Row) => item[f.of]);
      if (values.some((v) => typeof v !== "number" || !Number.isSafeInteger(v)))
        throw new GridsDbError(`${f.list}.${f.of} is not a number`, `list_${f.list}`);
      row[f.name] = safe(values.reduce((sum: bigint, v) => sum + BigInt(v as number), 0n));
    } else if ("formula" in f && f.formula && !readTime(t, f)) {
      row[f.name] = compute(f, row, t.fields as (Field | ListField)[]);
    }
  }
  return row;
}

/**
 * Only declared fields may be written, each with a value of its kind; names starting with grids_ or _ are never
 * fields. Checked before anything is computed from the values, so a wrong one is refused, never a formula error.
 */
function checkFields(t: Table, row: Row) {
  for (const [k, v] of Object.entries(row)) {
    const f = k.startsWith("_") || k.startsWith("grids_") ? undefined : t.fields.find((x) => x.name === k);
    if (!f) throw new GridsDbError(`unknown field ${k}`, "field");
    checkValue(f, v);
  }
}

/** A value of the field's kind; numbers are scaled integers, so anything a JavaScript number cannot hold exactly goes. */
function checkValue(f: Field, v: unknown) {
  if (v === null || v === undefined) return;
  if (!fitsShape(f, v)) throw new GridsDbError(`${f.name} does not take a value of this kind`, "value", undefined, { field: f.name });
  if (["integer", "decimal", "money", "reference"].includes(f.type) && !Number.isSafeInteger(v))
    throw new GridsDbError(`${f.name} is not a whole number in range`, "range", undefined, { field: f.name });
}

const jsonField = (f: Field | undefined) => !!f && (f.type === "list" || (f.type === "person" && !!f.multiple));

/** The kind of value a stored field takes from outside; numbers are checked for range on their own. */
function fitsShape(f: Field, v: unknown): boolean {
  switch (f.type) {
    case "integer":
    case "decimal":
    case "money":
    case "reference":
    case "sum":
      return typeof v === "number";
    case "boolean":
      return typeof v === "boolean";
    case "list":
      return Array.isArray(v);
    case "person":
      return f.multiple ? Array.isArray(v) && v.every((id) => typeof id === "string") : typeof v === "string";
    default:
      return typeof v === "string";
  }
}

/** Display name for a stored person id. Deleted people and groups stay as ids and read as deleted. */
export function personLabel(id: string, directory: Map<string, string>): string {
  return directory.get(id) ?? (id.startsWith("group:") ? "Gelöschte Gruppe" : "Gelöschte Person");
}

/** A list row with its computed columns. A column without a value is left out: the row rules read a stored null as one. */
function computeItem(fields: ListField[], input: Row): Row {
  const item: Row = Object.fromEntries(Object.entries({ ...input }).filter(([, value]) => value !== null && value !== undefined));
  for (const f of fields) if ("formula" in f && f.formula) item[f.name] = compute(f, item, fields);
  return item;
}

function safe(v: bigint): number {
  if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < -BigInt(Number.MAX_SAFE_INTEGER))
    throw new GridsDbError("sum exceeds safe integer range", "range");
  return Number(v);
}

// ---------- Versioned schema change with dry run and backup ----------

export type ChangeType = { op: "change_type"; table: string; field: string; to: Extract<Field, { type: "decimal" | "integer" }> };
export type DryRun = {
  step: ChangeType;
  rows: number;
  converted: number;
  empty: number;
  failed: { id: number; value: unknown }[];
  blocked: string | null;
  destructive: boolean;
  sql: string[];
};

/**
 * text -> scaled integer as one SQL expression, so dry run and apply cannot disagree.
 * A value whose digits do not fit 15 places after scaling is invalid, never clamped.
 */
export function textToScaled(col: string, scale: number): { valid: string; value: string } {
  const n = `replace(trim(${col}), ',', '.')`;
  const m = `ltrim(${n}, '-')`;
  const dot = `instr(${m}, '.')`;
  const zeros = "0".repeat(scale);
  const valid = `(${col} IS NULL OR trim(${col}) = '' OR (${m} GLOB '[0-9]*' AND ${m} NOT GLOB '*[^0-9.]*' AND (CASE WHEN ${dot} = 0 THEN length(${m}) ELSE ${dot} - 1 END) + ${scale} <= 15 AND length(${n}) - length(${m}) <= 1 AND (${dot} = 0 OR (length(${m}) - ${dot} BETWEEN 1 AND ${scale} AND instr(substr(${m}, ${dot} + 1), '.') = 0))))`;
  const digits = `CASE WHEN ${dot} = 0 THEN ${m} || '${zeros}' ELSE substr(${m}, 1, ${dot} - 1) || substr(substr(${m}, ${dot} + 1) || '${zeros}', 1, ${scale}) END`;
  const value = `CASE WHEN ${col} IS NULL OR trim(${col}) = '' THEN NULL ELSE (CASE WHEN substr(${n}, 1, 1) = '-' THEN -1 ELSE 1 END) * CAST(${digits} AS INTEGER) END`;
  return { valid, value };
}

/** Dry-run reads use a query-mode transaction: rsql's read route rejects SELECTs that call replace() (keyword filter). */
const read = async (base: GridsBase, sql: string) => (await base.store.transaction([{ sql, mode: "query" }]))[0]!.data ?? [];

/** The schema after a change, checked like any schema from outside. */
function nextSchemaFor(base: GridsBase, step: ChangeType): BaseSchema {
  checkTypeChangeCapacity(base.table(step.table));
  const t = base.table(step.table);
  const from = t.fields.find((f) => f.name === step.field);
  if (!from || from.type !== "text") throw new GridsDbError("only a text field changes to a number", "schema");
  if ("formula" in step.to && step.to.formula) throw new GridsDbError("a changed field cannot become a formula", "schema");
  // SQLite cannot drop a UNIQUE column, and finalising requires the field as it is: refuse before any backup.
  if (from.unique) throw new GridsDbError(`${step.field} is unique; it cannot change its type`, "schema");
  if (t.rules.finalise?.requires?.includes(step.field))
    throw new GridsDbError(`finalising requires ${step.field}; change that rule first`, "schema");
  // Table rules are CHECKs on the table itself; one that reads this field must change first.
  if (JSON.stringify(t.rules).includes(`"ref":${JSON.stringify(step.field)}`))
    throw new GridsDbError(`a rule of ${t.name} uses ${step.field}; change the rule first`, "schema");
  return parseSchema({
    version: base.schema.version + 1,
    tables: base.schema.tables.map((x) =>
      x.name === t.name
        ? { ...x, fields: x.fields.map((f) => (f.name === step.field ? { ...step.to, name: f.name, label: f.label } : f)) }
        : x,
    ),
  });
}

/** Which old values convert: valid number text that also meets the new field's own rules (required, minimum). */
function conversion(step: ChangeType): { ok: string; value: string } {
  const to = step.to;
  const { valid, value } = textToScaled(q(step.field), to.type === "decimal" ? to.scale : 0);
  const rules = [valid];
  if (to.required) rules.push(`(${value}) IS NOT NULL`);
  if (to.min !== undefined)
    rules.push(`((${value}) IS NULL OR (${value}) >= ${to.type === "decimal" ? scaled(to.min, to.scale) : to.min})`);
  return { ok: allSql(rules), value };
}

export async function dryRun(base: GridsBase, step: ChangeType): Promise<DryRun> {
  const nextSchema = nextSchemaFor(base, step);
  const t = base.table(step.table);
  const col = q(step.field);
  const conv = conversion(step);
  const [stats] = await read(
    base,
    `SELECT count(*) AS rows, sum(${col} IS NULL OR trim(${col}) = '') AS empty, sum(NOT ${conv.ok}) AS failed FROM ${q(step.table)}`,
  );
  const failed = (await read(base, `SELECT id, ${col} AS value FROM ${q(step.table)} WHERE NOT ${conv.ok} ORDER BY id LIMIT 20`)) as {
    id: number;
    value: unknown;
  }[];
  // A change never touches finalised data: any finalised row with a value blocks the step.
  let blocked: string | null = null;
  if (t.rules.finalise) {
    const [f] = await read(base, `SELECT count(*) AS n FROM ${q(step.table)} WHERE state = 'final' AND ${col} IS NOT NULL`);
    if ((f!.n as number) > 0) blocked = `${f!.n} finalisierte Datensätze enthalten Werte in ${step.field}`;
  }
  const rows = stats!.rows as number;
  const empty = (stats!.empty as number) ?? 0;
  const failedCount = (stats!.failed as number) ?? 0;
  return {
    step,
    rows,
    empty,
    failed,
    converted: Math.max(0, rows - empty - failedCount),
    blocked,
    destructive: true,
    sql: changeStatements(base, step, nextSchema, conv).map((s) => s.sql),
  };
}

/**
 * The column is replaced in place (rsql refuses to drop a table other tables point to). The new
 * column carries the field's minimum as its own CHECK; "required" holds through the generated
 * required triggers on every write path. The table's triggers are down meanwhile, so the audit
 * rows are written here.
 */
function changeStatements(base: GridsBase, step: ChangeType, nextSchema: BaseSchema, conv: { ok: string; value: string }): Statement[] {
  const t = base.table(step.table);
  const next = nextSchema.tables.find((x) => x.name === t.name)!;
  const T = q(t.name);
  const field = q(step.field);
  const tmp = q(`${step.field}__v${nextSchema.version}`);
  const to = step.to;
  const min = to.min === undefined ? "" : ` CHECK (${tmp} >= ${to.type === "decimal" ? scaled(to.min, to.scale) : to.min})`;
  return [
    ...tableTriggers(t, base.schema).map((tr) => ({ sql: `DROP TRIGGER ${q(tr.name)}` })),
    { sql: `ALTER TABLE ${T} ADD COLUMN ${tmp} INTEGER${min}` },
    { sql: `UPDATE ${T} SET ${tmp} = CASE WHEN ${conv.ok} THEN ${conv.value} END, revision = revision + 1 WHERE ${field} IS NOT NULL` },
    {
      sql: `INSERT INTO grids_audit (id, at, actor, table_name, row_id, op, before, after) SELECT (${AUDIT_ID} - 1 + row_number() OVER (ORDER BY id)), ${NOW}, ${ACTOR}, ?, id, 'update', json_object(?, ${field}), json_object(?, ${tmp}) FROM ${T} WHERE ${field} IS NOT NULL`,
      params: [step.table, step.field, step.field],
    },
    { sql: `ALTER TABLE ${T} DROP COLUMN ${field}` },
    { sql: `ALTER TABLE ${T} RENAME COLUMN ${tmp} TO ${field}` },
    ...tableTriggers(next, nextSchema).map((tr) => ({ sql: tr.sql })),
  ];
}

// ---------- Export and import ----------

/** Install only a fully rebuilt and verified import; no untrusted file reaches the host. */
export async function importBase(
  host: Host,
  name: string,
  file: Uint8Array,
  clock: () => string,
  limits: { bytes: number },
): Promise<GridsBase> {
  if (file.byteLength > limits.bytes) throw new GridsDbError("file exceeds the base's storage budget", "import");
  // The byte-oriented host seam remains for in-process callers. Transfer workers use paths and stream installation.
  const input = join(tmpdir(), `grids-import-${crypto.randomUUID()}.sqlite`);
  const output = `${input}.rebuilt`;
  const source = await open(input, "wx", 0o600);
  try {
    try {
      await source.writeFile(file);
    } finally {
      await source.close();
    }
    const rebuilt = await rebuildImport({ input, output }, limits);
    return new GridsBase(await host.importFile(name, new Uint8Array(await Bun.file(rebuilt.file).arrayBuffer())), rebuilt.schema, clock);
  } finally {
    await Promise.all(
      [input, output].map((path) =>
        unlink(path).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        }),
      ),
    );
  }
}

/**
 * Rebuild an untrusted SQLite file on disk without contacting its storage host.
 * The caller owns both private paths and their cleanup; input is a writable private copy,
 * whose WAL header is normalized in place. Output must not exist yet.
 * Rows are copied and checked one at a time. Both handles close before returning the output path.
 */
export async function rebuildImport(
  paths: { input: string; output: string },
  /** Bounds both the input file and the rebuilt database, including derived indexes. */
  limits: { bytes: number },
): Promise<{ file: string; schema: BaseSchema; records: number; searchRecords: number }> {
  if (!Number.isSafeInteger(limits.bytes) || limits.bytes <= 0)
    throw new GridsDbError("the import storage budget must be a positive safe integer", "import");
  if ((await stat(paths.input)).size > limits.bytes) throw new GridsDbError("file exceeds the base's storage budget", "import");
  // Bun's open flags cannot combine SQLITE_OPEN_URI with safeIntegers. Normalize only
  // the two journal-version bytes in the private copy, retaining exact integer reads.
  const input = await open(paths.input, "r+");
  try {
    const header = Buffer.alloc(20);
    const { bytesRead } = await input.read(header, 0, header.length, 0);
    if (bytesRead === 20 && header.subarray(0, 16).equals(Buffer.from("SQLite format 3\0")) && (header[18] === 2 || header[19] === 2))
      await input.write(Buffer.from([1, 1]), 0, 2, 18);
  } finally {
    await input.close();
  }
  let src: Database;
  try {
    src = new Database(paths.input, { readonly: true, safeIntegers: true });
  } catch (e) {
    throw new GridsDbError(`not a sound SQLite file: ${(e as Error).message}`, "import");
  }
  try {
    try {
      src.run("PRAGMA trusted_schema = OFF");
      src.run("PRAGMA cell_size_check = ON");
      src.run("PRAGMA temp_store = FILE");
      src.run("PRAGMA mmap_size = 0");
      const [check] = src.query("PRAGMA quick_check").values();
      if (check?.[0] !== "ok") throw new Error(String(check?.[0]));
    } catch (e) {
      throw new GridsDbError(`not a sound SQLite file: ${(e as Error).message}`, "import");
    }
    // Read rows only from ordinary tables without hidden or generated columns: a view, a virtual
    // table or a generated column of the same name could run the file's own SQL.
    const isTable = (name: string) =>
      (src.query("SELECT type FROM pragma_table_list WHERE schema = 'main' AND name = ?").get(name) as { type: string } | null)?.type ===
        "table" && !(src.query("SELECT count(*) AS n FROM pragma_table_xinfo(?) WHERE hidden <> 0").get(name) as { n: bigint }).n;
    let meta: Record<string, string>;
    let schema: BaseSchema;
    try {
      if (!isTable("grids_meta")) throw new GridsDbError("grids_meta is not a table", "import");
      checkImportCells(src, "grids_meta", ["key", "value"]);
      meta = Object.fromEntries(
        (
          src.query("SELECT key, value FROM grids_meta WHERE key IN ('format', 'schema') LIMIT 2").all() as { key: string; value: string }[]
        ).map((r) => [r.key, r.value]),
      );
      if (meta.format !== "1") throw new GridsDbError("unknown base format", "import");
      schema = parseSchema(JSON.parse(meta.schema ?? "null"));
      checkSchemaGrowth(schema);
      checkSchemaStatements(bootstrap(schema));
    } catch (e) {
      if (e instanceof GridsDbError) throw e;
      throw new GridsDbError(`invalid base metadata: ${(e as Error).message}`, "import");
    }
    const destination = await open(paths.output, "wx", 0o600);
    await destination.close();
    const out = new Database(paths.output);
    let records = 0;
    let searchRecords = 0;
    try {
      const pageSize = out.query<{ page_size: number }, []>("PRAGMA page_size").get()!.page_size;
      const pages = Math.floor(limits.bytes / pageSize);
      if (pages < 1) throw new GridsDbError("rebuilt file exceeds the base's storage budget", "import_too_large");
      out.run(`PRAGMA max_page_count = ${pages}`);
      // This is a new, private scratch file, never published before all checks pass. Discard it
      // after any error: disabling rollback avoids a second database-sized journal or RAM copy.
      out.run("PRAGMA journal_mode = OFF");
      out.run("PRAGMA foreign_keys = OFF");
      out.run("PRAGMA temp_store = FILE");
      out.run("PRAGMA mmap_size = 0");
      const tx = out.transaction(() => {
        // Plain tables first, data second, triggers last: copied rows keep ids, stamps and final state.
        for (const sql of metaTables.filter((s) => !s.startsWith("CREATE TRIGGER") && !s.startsWith("INSERT"))) out.run(sql);
        for (const t of schema.tables) {
          out.run(tableDdl(t));
          for (const sql of tableSupport(t)) out.run(sql);
        }
        const copy = (table: string, cols: string[]) => {
          if (!isTable(table)) throw new GridsDbError(`${table} is not a table`, "import");
          const fields = schema.tables.find((t) => t.name === table)?.fields ?? [];
          const chars = Object.fromEntries(
            fields.flatMap((f) => {
              const max =
                f.type === "text"
                  ? f.maxLength
                  : f.type === "date"
                    ? f.time
                      ? 20
                      : 10
                    : f.type === "select"
                      ? Math.max(...f.options.map((value) => [...value].length))
                      : undefined;
              return max === undefined ? [] : [[f.name, max]];
            }),
          );
          checkImportCells(src, table, cols, chars);
          const sel = src.query<Row, []>(`SELECT ${cols.map(q).join(", ")} FROM ${q(table)}`);
          const ins = out.query(`INSERT INTO ${q(table)} (${cols.map(q).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`);
          let copied = 0;
          for (const r of sel.iterate()) {
            ins.run(...cols.map((column) => plainValue(r[column])));
            copied++;
          }
          return copied;
        };
        copy("grids_meta", ["key", "value"]);
        // A file cannot bring a transaction capability, a retired fence or a delivery acknowledgement with it.
        out.run(
          "DELETE FROM grids_meta WHERE key IN ('expect','trash_restore','trash_purge','trash_install','identity_install','audit_erasure','retired','trashed','events_sent','snapshot_at','snapshot_of')",
        );
        out.run("DELETE FROM grids_meta WHERE key IN ('file_publish','file_maintenance','file_collection','file_install')");
        copy("grids_context", ["id"]);
        copy("grids_sequences", ["name", "prefix", "width", "next"]);
        copy("grids_migrations", ["version", "at", "actor", "steps", "report"]);
        copy("grids_views", ["id", "table_name", "name", "kind", "config"]);
        copy("grids_audit", ["id", "at", "actor", "table_name", "row_id", "op", "before", "after"]);
        for (const metadata of out.query<Row, []>("SELECT key,value FROM grids_meta WHERE key GLOB 'audit_event:*'").iterate()) {
          const key = String(metadata.key);
          const id = Number(key.slice("audit_event:".length));
          if (
            !Number.isSafeInteger(id) ||
            id < 1 ||
            key !== `audit_event:${id}` ||
            !AuditEventMetadataSchema.safeParse(JSON.parse(String(metadata.value))).success ||
            !out.query("SELECT 1 FROM grids_audit WHERE id=?").get(id)
          )
            throw new GridsDbError("invalid imported audit event metadata", "import");
        }
        if (isTable("grids_audit_erasures")) {
          copy("grids_audit_erasures", ["job_id", "audit_id", "table_id", "actor", "at", "erase_before", "erase_after"]);
          for (const receipt of out.query<Row, []>("SELECT * FROM grids_audit_erasures").iterate())
            if (!AuditErasureReceiptSchema.safeParse(receipt).success)
              throw new GridsDbError("invalid imported image-erasure metadata", "import");
        }
        if (isTable("grids_table_lifetimes")) {
          copy("grids_table_lifetimes", ["id", "name", "first_audit_id", "last_audit_id"]);
          for (const row of out.query<Row, []>("SELECT * FROM grids_table_lifetimes").iterate())
            if (
              !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(String(row.id)) ||
              !/^[a-z][a-z0-9_]{0,62}$/.test(String(row.name))
            )
              throw new GridsDbError("invalid imported table incarnation", "import");
          if (
            out
              .query(`WITH head(next) AS (SELECT ${AUDIT_ID})
            SELECT 1 FROM grids_table_lifetimes, head
            WHERE first_audit_id > head.next OR last_audit_id >= head.next LIMIT 1`)
              .get()
          )
            throw new GridsDbError("imported table incarnation extends beyond the audit head", "import");
          const overlapping = out
            .query(`SELECT 1 FROM (
            SELECT first_audit_id, lag(coalesce(last_audit_id, 9223372036854775807)) OVER
              (PARTITION BY name ORDER BY first_audit_id) AS previous_end
            FROM grids_table_lifetimes WHERE last_audit_id IS NULL OR last_audit_id >= first_audit_id
          ) WHERE first_audit_id <= previous_end LIMIT 1`)
            .get();
          if (overlapping) throw new GridsDbError("overlapping imported table incarnations", "import");
          const [coverage] = out.query<Row, []>("SELECT value FROM grids_meta WHERE key = 'table_lifetimes'").all();
          if (!coverage || !["1", "partial"].includes(String(coverage.value)))
            throw new GridsDbError("missing imported table provenance", "import");
          if (
            coverage.value === "1" &&
            out
              .query(`SELECT 1 FROM grids_audit a WHERE NOT EXISTS (
            SELECT 1 FROM grids_table_lifetimes t WHERE t.name = a.table_name AND t.first_audit_id <= a.id
              AND (t.last_audit_id IS NULL OR t.last_audit_id >= a.id)) LIMIT 1`)
              .get()
          )
            throw new GridsDbError("incomplete imported audit provenance", "import");
        } else {
          if (out.query("SELECT 1 FROM grids_meta WHERE key = 'table_lifetimes'").get())
            throw new GridsDbError("missing imported table-incarnation catalog", "import");
          for (const table of schema.tables) {
            const statement = beginTableLifetime(table.name, AUDIT_ID);
            out.query(statement.sql).run(...(statement.params ?? []));
          }
          out.run("INSERT INTO grids_meta (key, value) VALUES ('table_lifetimes', 'partial')");
        }
        if (
          out
            .query(`SELECT 1 FROM grids_audit_erasures e LEFT JOIN grids_audit a ON a.id=e.audit_id
            LEFT JOIN grids_table_lifetimes t ON t.id=e.table_id AND t.name=a.table_name
              AND t.first_audit_id<=a.id AND (t.last_audit_id IS NULL OR t.last_audit_id>=a.id)
            WHERE a.id IS NULL OR t.id IS NULL OR (e.erase_before AND a.before IS NOT NULL)
              OR (e.erase_after AND a.after IS NOT NULL) LIMIT 1`)
            .get()
        )
          throw new GridsDbError("inconsistent imported image-erasure evidence", "import");
        const activeNames = new Set<string>();
        for (const row of out.query<Row, []>("SELECT name FROM grids_table_lifetimes WHERE last_audit_id IS NULL").iterate()) {
          activeNames.add(String(row.name));
          if (activeNames.size > schema.tables.length)
            throw new GridsDbError("imported active table incarnations do not match the schema", "import");
        }
        if (activeNames.size !== schema.tables.length || schema.tables.some((table) => !activeNames.has(table.name)))
          throw new GridsDbError("imported active table incarnations do not match the schema", "import");
        // An upload's internally consistent catalog is not proof of its historical origin.
        // Only our own backup/restore paths can retain complete provenance.
        out.run("UPDATE grids_meta SET value = 'partial' WHERE key = 'table_lifetimes'");
        if (src.query("SELECT name FROM sqlite_schema WHERE name = 'grids_trash'").get()) {
          copy("grids_trash", ["table_name", "row_id", "deletion_id", "deleted_at", "deleted_by", "revision", "record"]);
          for (const row of out.query<Row, []>("SELECT * FROM grids_trash").iterate()) {
            const snapshot = JSON.parse(String(row.record));
            if (
              !schema.tables.some((t) => t.name === row.table_name) ||
              !Number.isSafeInteger(row.row_id) ||
              !Number.isSafeInteger(row.revision) ||
              !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(String(row.deletion_id)) ||
              typeof snapshot.created_at !== "string" ||
              typeof snapshot.created_by !== "string" ||
              typeof snapshot.updated_at !== "string" ||
              typeof snapshot.updated_by !== "string" ||
              Object.hasOwn(snapshot, "_trash")
            )
              throw new GridsDbError("invalid trashed record", "import");
          }
          out.run(
            "INSERT INTO grids_meta (key, value) SELECT 'record_floor', CAST(max(row_id) AS TEXT) FROM grids_trash HAVING count(*) > 0 ON CONFLICT (key) DO UPDATE SET value = CAST(max(CAST(grids_meta.value AS INTEGER), CAST(excluded.value AS INTEGER)) AS TEXT)",
          );
        }
        out.run("INSERT INTO grids_meta (key, value) VALUES ('trash', '3') ON CONFLICT (key) DO UPDATE SET value = '3'");
        const hasFiles = src.query("SELECT name FROM sqlite_schema WHERE name IN ('grids_files', 'grids_file_chunks')").all().length;
        if (hasFiles) {
          if (!isTable("grids_files") || !isTable("grids_file_chunks"))
            throw new GridsDbError("file storage is not plain tables", "import");
          const claimed = src.query("SELECT 1 FROM pragma_table_info('grids_files') WHERE name = 'claimed_at'").get();
          checkImportCells(src, "grids_files", [
            "sha256",
            "type",
            "size",
            "chunks",
            "created_at",
            "created_by",
            "locked_at",
            "locked_by",
            ...(claimed ? ["claimed_at"] : []),
          ]);
          copyFiles(src, out);
        }
        for (const t of schema.tables)
          for (const f of t.fields)
            if (f.type === "file") {
              const hash = fileHashSql(`json_extract(d.record, '$.${f.name}')`);
              if (
                out
                  .query(
                    `SELECT 1 FROM grids_trash d WHERE d.table_name = ? AND (${hash}) IS NOT NULL AND NOT EXISTS (SELECT 1 FROM grids_files WHERE sha256 = (${hash})) LIMIT 1`,
                  )
                  .get(t.name)
              )
                throw new GridsDbError(`trashed ${t.name}.${f.name} names a missing file`, "import");
            }
        out.run(auditFileRefs("1"));
        out.run(trashFileRefs("1"));
        out.run("INSERT INTO grids_meta (key, value) VALUES ('files', '3') ON CONFLICT (key) DO UPDATE SET value = '3'");
        for (const t of schema.tables) {
          const copied = copy(t.name, storedColumns(t));
          records += copied;
          if (searchDdl(t)) searchRecords += copied;
        }
        for (const t of schema.tables) {
          if (out.query(`SELECT 1 FROM grids_trash d JOIN ${q(t.name)} r ON r.id = d.row_id WHERE d.table_name = ? LIMIT 1`).get(t.name))
            throw new GridsDbError("a record cannot be active and trashed", "import");
        }
        // Values only Grids computes (no exact SQL check) are recomputed and must match.
        for (const t of schema.tables) {
          const own = t.fields.filter((f) => gridsOnly(t, f));
          if (!own.length) continue;
          for (const stored of out.query<Row, []>(`SELECT * FROM ${q(t.name)}`).iterate()) {
            const input: Row = { ...stored };
            for (const f of t.fields) if (jsonField(f)) input[f.name] = JSON.parse(stored[f.name] as string);
            let again: Row;
            try {
              again = computeRow(t, input);
            } catch {
              throw new GridsDbError(`imported row ${t.name} ${stored.id} cannot be computed`, "import");
            }
            for (const f of own) {
              const want = jsonField(f) ? JSON.stringify(again[f.name]) : again[f.name];
              const have = jsonField(f) ? JSON.stringify(input[f.name]) : stored[f.name];
              if (want !== have) throw new GridsDbError(`imported ${t.name}.${f.name} does not match its formula`, "import");
            }
          }
        }
        // The copied rows bypassed the insert and finalise triggers: check what those triggers enforce.
        for (const t of schema.tables)
          for (const c of importChecks(t))
            if ((out.query(c.sql).get() as { n: number }).n) throw new GridsDbError(`imported rows break ${c.name}`, "import");
        // Derived data is rebuilt, never copied: Summe über Verweis from the child rows.
        for (const t of schema.tables) {
          const refsums = t.fields.filter((f): f is Extract<Field, { type: "refsum" }> => f.type === "refsum");
          if (!refsums.length) continue;
          out.run(
            `INSERT INTO ${q(`grids_sums_${t.name}`)} (id, ${refsums.map((f) => q(f.name)).join(", ")}) SELECT p.id, ${refsums.map((f) => `coalesce((SELECT sum(c.${q(f.of)}) FROM ${q(f.table)} c WHERE c.${q(f.ref)} = p.id), 0)`).join(", ")} FROM ${q(t.name)} p`,
          );
        }
        lockImportedFiles(out, schema.tables);
        for (const sql of metaTables.filter((s) => s.startsWith("CREATE TRIGGER"))) out.run(sql);
        for (const t of schema.tables) {
          const fts = searchDdl(t);
          if (fts) out.run(fts);
          for (const tr of tableTriggers(t, schema)) out.run(tr.sql);
        }
      });
      tx();
      out.run("PRAGMA foreign_keys = ON");
      const fk = out.query("PRAGMA foreign_key_check").get();
      if (fk) throw new GridsDbError("broken references in import", "import");
      reindexSearch(out, schema);
      await verifyRows(schema, async (sql, params = []) => out.query(sql).all(...params) as Row[]);
      return { file: paths.output, schema, records, searchRecords };
    } catch (e) {
      if (e instanceof GridsDbError) {
        if (e.details?.record && e.details.list)
          throw new GridsDbError(e.message, e.code, e.statementIndex, { ...e.details, records, tables: schema.tables.length });
        throw e;
      }
      // The page limit also applies to FTS rebuilding after the copy transaction.
      if (e instanceof Error && "code" in e && e.code === "SQLITE_FULL") {
        // SQLite clears LAST_ERRNO on ENOSPC and can roll back allocated pages before SQLITE_FULL.
        // Require measured headroom on both output and temporary filesystems before blaming the quota.
        const filesystems = await Promise.all([statfs(dirname(paths.output), { bigint: true }), statfs(tmpdir(), { bigint: true })]).catch(
          () => null,
        );
        if (!filesystems || filesystems.some(({ bavail, bsize }) => bavail * bsize < BigInt(limits.bytes)))
          throw new GridsDbError("the import scratch filesystem has insufficient or unknown free space", "unavailable");
        throw new GridsDbError("rebuilt file exceeds the base's storage budget", "import_too_large");
      }
      // A copied row that breaks a column rule (CHECK, NOT NULL, UNIQUE, type) refuses the whole file.
      throw new GridsDbError(`imported rows break a rule: ${(e as Error).message}`, "import");
    } finally {
      out.close();
    }
  } finally {
    src.close();
  }
}

/**
 * SQLite inspects lengths before a value crosses into JS. Declared text/date/choice bounds
 * and the existing 1 MiB SQL response budget cap single cells and whole copied rows.
 */
function checkImportCells(src: Database, table: string, columns: string[], chars: Record<string, number> = {}) {
  const sums = columns.map((col) => `coalesce(length(CAST(${q(col)} AS BLOB)), 0)`);
  const maxima = columns.map((col, i) => `max(length(${q(col)})) AS c${i}`);
  const row = src
    .query<Record<string, bigint | null>, []>(`SELECT max(${sumSql(sums)}) AS bytes, ${maxima.join(", ")} FROM ${q(table)}`)
    .get()!;
  if (row.bytes !== null && row.bytes! > BigInt(GRIDS_QUERY_BYTES))
    throw new GridsDbError(`imported row in ${table} exceeds the SQL response budget`, "import");
  for (const [i, col] of columns.entries())
    if (chars[col] !== undefined && row[`c${i}`] !== null && row[`c${i}`]! > BigInt(chars[col]!))
      throw new GridsDbError(`imported ${table}.${col} exceeds its length limit`, "import");
}

/** A value read with safe integers: out-of-range integers are refused, never rounded. */
function plainValue(v: unknown): string | number | null {
  if (typeof v === "bigint") {
    if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < -BigInt(Number.MAX_SAFE_INTEGER))
      throw new GridsDbError("imported number out of range", "import");
    return Number(v);
  }
  if (v === null || typeof v === "string" || typeof v === "number") return v;
  throw new GridsDbError("imported value of an unknown kind", "import");
}

/** Fields whose stored value only Grids checks: formulas without an exact SQL check, and lists with such sub-formulas. */
function gridsOnly(t: Table, f: Field): boolean {
  if (!stored(t, f)) return false;
  if (f.type === "list") return f.fields.some((x) => "formula" in x && !!x.formula && !formulaSql(x, f.fields, (n) => n));
  return "formula" in f && !!f.formula && !formulaSql(f, t.fields as (Field | ListField)[], (n) => n);
}

/** Rebuild FTS rows for imported data (no triggers fired during the copy). */
function reindexSearch(db: Database, schema: BaseSchema) {
  for (const t of schema.tables) {
    if (!searchDdl(t)) continue;
    const ins = tableTriggers(t, schema).find((x) => x.name.endsWith("_fts_ins"))!;
    const body = /VALUES \(NEW\.id, (.*)\); END$/.exec(ins.sql)![1]!.replaceAll("NEW.", "r.");
    db.run(`INSERT INTO ${q(`${t.name}_search`)} (rowid, body) SELECT r.id, ${body} FROM ${q(t.name)} r`);
  }
}

/** Integrity check: Summe fields equal their lists, Summe über Verweis equals a fresh recount. */
export async function verify(base: GridsBase) {
  return verifyRows(base.schema, (sql, params) => base.store.query(sql, params));
}

async function verifyRows(schema: BaseSchema, query: BaseStore["query"]) {
  for (const t of schema.tables)
    for (const f of t.fields)
      if (f.type === "refsum") {
        const [r] = await query(
          `SELECT count(*) AS n FROM ${q(t.name)} p LEFT JOIN ${q(`grids_sums_${t.name}`)} s ON s.id = p.id WHERE s.${q(f.name)} IS NOT coalesce((SELECT sum(c.${q(f.of)}) FROM ${q(f.table)} c WHERE c.${q(f.ref)} = p.id), 0)`,
        );
        if ((r!.n as number) > 0) throw new GridsDbError(`${t.name}.${f.name} does not match its rows`, "sum");
      } else if (f.type === "sum") {
        const [r] = await query(
          `SELECT r.id FROM ${q(t.name)} r WHERE r.${q(f.name)} IS NOT coalesce((SELECT sum(json_extract(j.value, ?)) FROM json_each(r.${q(f.list)}) j), 0) ORDER BY r.id LIMIT 1`,
          [`$.${f.of}`],
        );
        if (r)
          throw new GridsDbError(`${t.name}.${f.name} does not match its list`, "import", undefined, {
            record: `${t.name}/${r.id}`,
            field: f.name,
            list: f.list,
          });
      }
}

/** Upgrade the embedded preview tables without opening a retired or trashed base for record writes. */
export async function upgradeFileTables(store: BaseStore, row: Record<string, unknown>) {
  // A stale cold opener can commit its fence after another opener finishes installation.
  // Resume even with a version marker: otherwise a crash can leave writers fenced forever.
  if (row.files != null && !["1", "2", "3", "4"].includes(String(row.files)))
    throw new GridsDbError("Unsupported attachment layout.", "unavailable");
  if (row.files === "4" && (!store.objects || row.file_install))
    throw new GridsDbError("This base needs its attachment store.", "unavailable");
  if (row.files !== "4" && (row.files !== "3" || row.file_install)) {
    await store.transaction([
      {
        sql: "INSERT INTO grids_meta(key,value) SELECT 'files','stale' WHERE EXISTS (SELECT 1 FROM grids_meta WHERE key='files' AND value='4')",
      },
      { sql: fileInstallGuard.replace("CREATE TRIGGER ", "CREATE TRIGGER IF NOT EXISTS ") },
      { sql: "INSERT INTO grids_meta (key, value) VALUES ('file_install', '1') ON CONFLICT (key) DO NOTHING" },
    ]);
    const [current] = await store.query("SELECT value FROM grids_meta WHERE key = 'schema'");
    const schema = parseSchema(JSON.parse(String(current?.value)));
    await store.transaction(
      fileTables
        .filter((sql) => sql.startsWith("CREATE TABLE"))
        .map((sql) => ({ sql: sql.replace("CREATE TABLE ", "CREATE TABLE IF NOT EXISTS ") })),
    );
    const installed = await store.query(
      "SELECT name, sql FROM sqlite_master WHERE name IN ('grids_files', 'grids_file_uploads', 'grids_file_uploads_age')",
    );
    // These definitions are engine-generated. Keep the cold read on rsql's supported SELECT surface.
    for (const [table, column] of [
      ["grids_files", "claimed_at"],
      ["grids_file_uploads", "upload_id"],
    ] as const) {
      if (installed.some((c) => c.name === table && new RegExp(`\\b${column}\\b`).test(String(c.sql)))) continue;
      try {
        await store.transaction([{ sql: `ALTER TABLE ${table} ADD COLUMN ${column} TEXT` }]);
      } catch (error) {
        // Another cold opener may have added this exact column since the catalog read.
        if (!(error instanceof GridsDbError) || error.code !== "sql") throw error;
        // rsql redacts SQLite's duplicate-column message. Confirm the completed DDL instead.
        const [current] = await store.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", [table]);
        if (!new RegExp(`\\b${column}\\s+TEXT\\b`).test(String(current?.sql))) throw error;
      }
    }
    const definitions = [
      ...fileTables.filter((sql) => !sql.startsWith("CREATE TABLE")),
      ...schema.tables.flatMap((t) => fileTableTriggers(t).map((tr) => tr.sql)),
    ];
    // Each replacement is idempotent and the install fence keeps writers out, so they share transactions: one round
    // trip per batch instead of one per trigger, which a cold open on rsql otherwise pays some twenty times (#5583).
    // rsql accepts at most 100 statements in one transaction; a DROP and its CREATE stay in the same one.
    const batches: Statement[][] = [[]];
    const add = (...group: Statement[]) => {
      if (batches.at(-1)!.length + group.length > SQL_TRANSACTION_STATEMENTS) batches.push([]);
      batches.at(-1)!.push(...group);
    };
    for (const sql of definitions) {
      const name = /^CREATE TRIGGER (\S+)/.exec(sql)?.[1];
      if (name) add({ sql: `DROP TRIGGER IF EXISTS ${name}` }, { sql });
      else if (!installed.some((entry) => entry.name === /^CREATE INDEX (\S+)/.exec(sql)?.[1])) add({ sql });
    }
    // Rebuild expression indexes from the previous preview; their filename and coverage rules changed.
    for (const t of schema.tables)
      for (const f of t.fields.filter((f) => f.type === "file"))
        add(
          { sql: `DROP INDEX IF EXISTS ${q(`grids_${t.name}_${f.name}_file`)}` },
          { sql: fileIndexes(t).find((sql) => sql.includes(q(`grids_${t.name}_${f.name}_file`)))! },
        );
    for (const batch of batches) if (batch.length) await store.transaction(batch);
    let after = 0;
    for (;;) {
      const page = await store.query("SELECT id FROM grids_audit WHERE id > ? ORDER BY id LIMIT 1000", [after]);
      if (!page.length) break;
      const last = Number(page.at(-1)!.id);
      await store.transaction([{ sql: auditFileRefs("a.id > ? AND a.id <= ?"), params: [after, last, after, last] }]);
      after = last;
    }
    // Old staged blocks have no reliable start time. Mark them now rather than guessing an age.
    await store.transaction([
      {
        sql: "INSERT OR IGNORE INTO grids_file_uploads (sha256, started_at, started_by) SELECT sha256, strftime('%Y-%m-%dT%H:%M:%fZ','now'), 'system:preview-upgrade' FROM grids_file_chunks WHERE NOT EXISTS (SELECT 1 FROM grids_files WHERE grids_files.sha256 = grids_file_chunks.sha256) GROUP BY sha256",
      },
    ]);
    await store.transaction([
      { sql: "INSERT INTO grids_meta (key, value) VALUES ('files', '3') ON CONFLICT (key) DO UPDATE SET value = '3'" },
      { sql: "DELETE FROM grids_meta WHERE key = 'file_install'" },
    ]);
    return schema;
  }
  return undefined;
}
