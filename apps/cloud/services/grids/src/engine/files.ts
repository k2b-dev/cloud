import type { Database } from "bun:sqlite";
import type { Table } from "./model";
import {
  checkSchemaTransaction,
  either,
  SQL_TRANSACTION_STATEMENTS,
  schemaRequestBytes,
  WRITE_CONTEXT_STATEMENTS,
  writeEnvelope,
} from "./schema-sql";
import type { Statement } from "./store";
import { GridsDbError } from "./store";

/** 384 KiB of bytes becomes 768 KiB of hex, below rsql's 1 MiB request and 4 MiB response limits. */
export const FILE_CHUNK = 384 * 1024;
/** An unpublished upload expires only after this much inactivity; every successful staging write renews it. */
export const FILE_STAGING_IDLE_MS = 48 * 60 * 60 * 1000;
/** A margin below the measured 92-term flat EXISTS limit; marking statements avoid reused CTEs. */
export const FILE_REFERENCE_GROUP = 32;
export const FILE_SWEEP_ACTOR = { id: "system:grids-file-sweep" };
/** A maintenance turn needs this many actual block bytes to make progress on its next file. */
export class FileMaintenanceBudgetError extends GridsDbError {
  constructor(readonly requiredBytes: number) {
    super(`the next file needs a maintenance byte budget of ${requiredBytes}`, "file_budget", undefined, { bytes: requiredBytes });
  }
}
export type FileInput = { sha256: string; type: string; size: number; chunks: number };
export type FileMetadata = FileInput & {
  objectId?: string;
  createdAt: string;
  createdBy: string;
  lockedAt: string | null;
  lockedBy: string | null;
};
/** `startedAt`/`startedBy` name the latest staging activity, including an identical block retry. */
export type FileUpload = { uploadId: string; startedAt: string; startedBy: string };
export const FILE_HASH = /^[0-9a-f]{64}$/;
const q = (name: string) => `"${name.replaceAll('"', '""')}"`;
const ctx = (name: string) => `(SELECT ${name} FROM grids_context WHERE id = 1)`;
export const fileInstallGuard =
  "CREATE TRIGGER grids_context_file_install BEFORE UPDATE ON grids_context WHEN NEW.actor IS NOT NULL AND EXISTS (SELECT 1 FROM grids_meta WHERE key = 'file_install') BEGIN SELECT RAISE(ABORT, 'grids:unavailable'); END";

/** Canonical managed references; old opaque values remain outside this storage contract. */
export function parseFileRef(value: unknown): { sha256: string; name: string } | null {
  if (typeof value !== "string") return null;
  const match = /^file:([0-9a-f]{64}):(.*)$/s.exec(value);
  if (!match || !match[2] || [...match[2]].length > 255 || /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069/\\]/.test(match[2])) return null;
  return { sha256: match[1]!, name: match[2] };
}
const filePrefixSql = (v: string) =>
  `substr(${v}, 1, 5) = 'file:' AND substr(${v}, 70, 1) = ':' AND length(substr(${v}, 6, 64)) = 64 AND substr(${v}, 6, 64) NOT GLOB '*[^0-9a-f]*'`;
export const invalidFileNameSql = (v: string) =>
  `(${filePrefixSql(v)}) AND (length(substr(${v}, 71)) NOT BETWEEN 1 AND 255 OR instr(${v}, char(0)) > 0 OR substr(${v}, 71) GLOB ('*[' || char(1) || '-' || char(31) || char(127) || '-' || char(159) || char(8234) || '-' || char(8238) || char(8294) || '-' || char(8297) || '/\\]*'))`;
/** Retention and locks match the hash prefix even when an older name is invalid today. */
export const fileHashSql = (v: string) => `CASE WHEN (${filePrefixSql(v)}) THEN substr(${v}, 6, 64) END`;

/** Retained audit references include fields and tables absent from the current schema. */
export const auditFileRefs = (where: string) => `INSERT INTO grids_file_audit_refs (sha256, audit_id)
  SELECT source.sha256, source.audit_id FROM (
  SELECT (${fileHashSql("j.atom")}) AS sha256, a.id AS audit_id FROM grids_audit a, json_tree(CASE WHEN json_valid(a.before) THEN a.before ELSE NULL END) j
  WHERE ${where} AND j.type = 'text' AND (${fileHashSql("j.atom")}) IS NOT NULL
  UNION SELECT (${fileHashSql("j.atom")}), a.id FROM grids_audit a, json_tree(CASE WHEN json_valid(a.after) THEN a.after ELSE NULL END) j
  WHERE ${where} AND j.type = 'text' AND (${fileHashSql("j.atom")}) IS NOT NULL) source
  WHERE NOT EXISTS (SELECT 1 FROM grids_file_audit_refs old WHERE old.sha256 = source.sha256 AND old.audit_id = source.audit_id)`;

/** Freeze a bounded page and its actual block-byte budget before deletion changes any sums. */
export function fileMaintenancePlan(
  page: string,
  eligible: string,
  params: Statement["params"],
  maxBytes: number,
  limit: number,
): Statement {
  return {
    sql: `WITH budget AS (SELECT ? AS bytes, ? AS count), page AS MATERIALIZED (${page}),
      candidates AS (${eligible}), sized AS (SELECT *, sum(bytes) OVER (ORDER BY sort_key) AS total FROM candidates),
      chosen AS (SELECT * FROM sized WHERE total <= (SELECT bytes FROM budget))
      INSERT INTO grids_meta (key, value) SELECT 'file_maintenance', json_object(
        'hashes', json((SELECT json_group_array(sha256) FROM chosen)),
        'bytes', coalesce((SELECT sum(bytes) FROM chosen), 0),
        'requiredBytes', CASE WHEN NOT EXISTS (SELECT 1 FROM chosen) THEN coalesce((SELECT bytes FROM sized ORDER BY sort_key LIMIT 1), 0) ELSE 0 END,
        'after', CASE WHEN EXISTS (SELECT 1 FROM sized WHERE total > (SELECT bytes FROM budget)) THEN (SELECT max(sort_key) FROM chosen)
          WHEN (SELECT count(*) FROM page) = (SELECT count FROM budget) THEN (SELECT max(sort_key) FROM page) ELSE NULL END)`,
    params: [maxBytes, limit, ...(params ?? [])],
  };
}
export const maintenanceHashes =
  "SELECT value FROM json_each((SELECT json_extract(value, '$.hashes') FROM grids_meta WHERE key = 'file_maintenance'))";
export const maintenanceResult: Statement = {
  sql: "SELECT json_extract(value, '$.after') AS after, json_extract(value, '$.bytes') AS bytes, json_extract(value, '$.requiredBytes') AS requiredBytes FROM grids_meta WHERE key = 'file_maintenance'",
  mode: "query",
};

/** Freeze one page, mark live references in bounded statements, then apply its byte budget atomically. */
export function fileCollectionPlan(
  tables: Table[],
  input: { after: string; limit: number; cutoff: string; maxBytes: number },
): Statement[] {
  const statements: Statement[] = [
    {
      sql: `INSERT INTO grids_meta (key, value)
        SELECT 'file_collection', json_group_array(json_object(
          'sha256', f.sha256, 'sort_key', f.sha256,
          'bytes', f.size,
          'eligible', f.locked_at IS NULL AND f.created_at < ? AND coalesce(f.claimed_at, f.created_at) < ?
            AND NOT EXISTS (SELECT 1 FROM grids_file_audit_refs a WHERE a.sha256 = f.sha256)
            AND NOT EXISTS (SELECT 1 FROM grids_file_trash_refs d WHERE d.sha256 = f.sha256)))
        FROM (SELECT * FROM grids_files WHERE sha256 > ? ORDER BY sha256 LIMIT ?) f`,
      params: [input.cutoff, input.cutoff, input.after, input.limit],
    },
  ];
  // The reserved grids_ prefix prevents domain table names from shadowing the correlated page alias.
  const live = tables.flatMap((t) =>
    t.fields
      .filter((f) => f.type === "file")
      .map((f) => `EXISTS (SELECT 1 FROM ${q(t.name)} WHERE (${fileHashSql(q(f.name))}) = json_extract(grids_page.value, '$.sha256'))`),
  );
  for (let at = 0; at < live.length; at += FILE_REFERENCE_GROUP)
    statements.push({
      sql: `UPDATE grids_meta SET value = (SELECT json_group_array(json_set(grids_page.value, '$.eligible',
        CASE WHEN json_extract(grids_page.value, '$.eligible') AND ${either(live.slice(at, at + FILE_REFERENCE_GROUP))}
          THEN 0 ELSE json_extract(grids_page.value, '$.eligible') END)) FROM json_each(grids_meta.value) grids_page)
        WHERE key = 'file_collection'`,
    });
  statements.push(
    fileMaintenancePlan(
      `SELECT json_extract(grids_page.value, '$.sha256') AS sha256, json_extract(grids_page.value, '$.sort_key') AS sort_key,
        json_extract(grids_page.value, '$.bytes') AS bytes, json_extract(grids_page.value, '$.eligible') AS eligible
        FROM grids_meta m, json_each(m.value) grids_page WHERE m.key = 'file_collection'`,
      "SELECT * FROM page WHERE eligible",
      [],
      input.maxBytes,
      input.limit,
    ),
    { sql: `DELETE FROM grids_files WHERE sha256 IN (${maintenanceHashes})` },
    maintenanceResult,
    { sql: "DELETE FROM grids_meta WHERE key IN ('file_maintenance', 'file_collection')" },
  );
  return statements;
}

// Reserve the largest cursor, page and numeric parameters used by the scheduled collector.
const collectionReservation = {
  after: "f".repeat(64),
  limit: 1000,
  cutoff: "9999-12-31T23:59:59.999Z",
  maxBytes: Number.MAX_SAFE_INTEGER,
};
/** The same generated fixed plan and group size used by collection, including its real write envelope. */
export const FILE_COLLECTION_FIELDS_MAX =
  (SQL_TRANSACTION_STATEMENTS - WRITE_CONTEXT_STATEMENTS - fileCollectionPlan([], collectionReservation).length) * FILE_REFERENCE_GROUP;

/** Growth must leave the scheduled collector a valid atomic request, including long field/table names. */
export function checkFileCollectionGrowth(next: Table[], current: Table[] = []): void {
  const count = (tables: Table[]) => tables.reduce((n, table) => n + table.fields.filter((field) => field.type === "file").length, 0);
  const size = count(next);
  const previous = count(current);
  if (size > Math.max(FILE_COLLECTION_FIELDS_MAX, previous))
    throw new GridsDbError(
      `A base has at most ${FILE_COLLECTION_FIELDS_MAX} file fields across its tables so file cleanup fits one transaction.`,
      "schema",
    );
  if (!size) return;
  const reserve = (tables: Table[]) =>
    writeEnvelope(
      Number.MAX_SAFE_INTEGER,
      FILE_SWEEP_ACTOR.id,
      collectionReservation.cutoff,
      fileCollectionPlan(tables, collectionReservation),
    );
  const plan = reserve(next);
  try {
    checkSchemaTransaction(plan);
  } catch {
    // Stored legacy schemas remain readable and can shrink; never increase an already oversized cleanup request.
    if (size <= previous) {
      const old = reserve(current);
      if (plan.length <= old.length && schemaRequestBytes(plan) <= schemaRequestBytes(old)) return;
    }
    throw new GridsDbError(
      "The file fields generate too much SQL for atomic cleanup; remove file fields or shorten their names.",
      "schema",
    );
  }
}

/** Metadata and audit rules are identical in the live base and in the self-contained transfer file. */
const fileMetadata = [
  fileInstallGuard,
  `CREATE TABLE grids_files (sha256 TEXT PRIMARY KEY CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
    type TEXT NOT NULL CHECK (length(type) BETWEEN 1 AND 129),
    size INTEGER NOT NULL CHECK (size >= 0),
    chunks INTEGER NOT NULL CHECK (chunks = max(1, (size + ${FILE_CHUNK - 1}) / ${FILE_CHUNK})),
    created_at TEXT NOT NULL, created_by TEXT NOT NULL, claimed_at TEXT,
    locked_at TEXT, locked_by TEXT, CHECK ((locked_at IS NULL) = (locked_by IS NULL))) STRICT`,
  `CREATE TABLE grids_file_uploads (sha256 TEXT PRIMARY KEY, started_at TEXT NOT NULL, started_by TEXT NOT NULL, upload_id TEXT) STRICT`,
  `CREATE INDEX grids_file_uploads_age ON grids_file_uploads (started_at, sha256)`,
  `CREATE TABLE grids_file_audit_refs (sha256 TEXT NOT NULL, audit_id INTEGER NOT NULL, PRIMARY KEY (sha256, audit_id)) STRICT, WITHOUT ROWID`,
  `CREATE TRIGGER grids_file_audit_insert AFTER INSERT ON grids_audit BEGIN ${auditFileRefs("a.id = NEW.id")}; END`,
  `CREATE TRIGGER grids_file_audit_refs_no_update BEFORE UPDATE ON grids_file_audit_refs BEGIN SELECT RAISE(ABORT, 'grids:audit_append_only'); END`,
  `CREATE TRIGGER grids_file_audit_refs_no_delete BEFORE DELETE ON grids_file_audit_refs BEGIN SELECT RAISE(ABORT, 'grids:audit_append_only'); END`,
  `CREATE TRIGGER grids_file_audit_refs_no_replace BEFORE INSERT ON grids_file_audit_refs WHEN EXISTS (SELECT 1 FROM grids_file_audit_refs WHERE sha256 = NEW.sha256 AND audit_id = NEW.audit_id) BEGIN SELECT RAISE(ABORT, 'grids:audit_append_only'); END`,
  `CREATE TRIGGER grids_files_update BEFORE UPDATE ON grids_files WHEN
    NEW.sha256 IS NOT OLD.sha256 OR NEW.type IS NOT OLD.type OR NEW.size IS NOT OLD.size OR NEW.chunks IS NOT OLD.chunks OR NEW.created_at IS NOT OLD.created_at OR NEW.created_by IS NOT OLD.created_by OR
    ${ctx("actor")} IS NULL OR NOT (
      (NEW.locked_at IS OLD.locked_at AND NEW.locked_by IS OLD.locked_by AND NEW.claimed_at IS ${ctx("now")}) OR
      (OLD.locked_at IS NULL AND NEW.locked_at IS ${ctx("now")} AND NEW.locked_by IS ${ctx("actor")} AND NEW.claimed_at IS OLD.claimed_at))
    BEGIN SELECT RAISE(ABORT, 'grids:file_locked'); END`,
  `CREATE TRIGGER grids_files_delete BEFORE DELETE ON grids_files WHEN ${ctx("actor")} IS NULL OR OLD.locked_at IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'grids:file_locked'); END`,
  `CREATE TRIGGER grids_files_publish AFTER INSERT ON grids_files BEGIN
    DELETE FROM grids_file_uploads WHERE sha256 = NEW.sha256;
    END`,
];

const publication = (incomplete: string) => `CREATE TRIGGER grids_files_insert BEFORE INSERT ON grids_files BEGIN
    SELECT CASE WHEN ${ctx("actor")} IS NULL OR NEW.created_by IS NOT ${ctx("actor")} OR NEW.created_at IS NOT ${ctx("now")} OR NEW.claimed_at IS NOT ${ctx("now")} OR NEW.locked_at IS NOT NULL OR NEW.locked_by IS NOT NULL THEN RAISE(ABORT, 'grids:stamp')
      WHEN EXISTS (SELECT 1 FROM grids_files WHERE sha256 = NEW.sha256) THEN RAISE(ABORT, 'grids:file_immutable')
      WHEN NOT EXISTS (SELECT 1 FROM grids_file_uploads WHERE sha256 = NEW.sha256 AND upload_id IS NOT NULL AND upload_id = (SELECT value FROM grids_meta WHERE key = 'file_publish')) THEN RAISE(ABORT, 'grids:file_changed')
      WHEN ${incomplete} THEN RAISE(ABORT, 'grids:file_incomplete') END;
    END`;
const cleanup = (payload: string) => `CREATE TRIGGER grids_files_cleanup AFTER DELETE ON grids_files BEGIN
    DELETE FROM ${payload} WHERE sha256 = OLD.sha256;
    DELETE FROM grids_file_uploads WHERE sha256 = OLD.sha256;
    END`;

/** Portable SQLite archives contain the actual bytes and never trust a storage location supplied by an importer. */
export const archivePayload = `CREATE TABLE grids_file_chunks (sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
    n INTEGER NOT NULL CHECK (n >= 0), data BLOB NOT NULL CHECK (length(data) <= ${FILE_CHUNK}),
    PRIMARY KEY (sha256, n)) STRICT, WITHOUT ROWID`;
export const archiveGuards = [
  publication(
    `(SELECT count(*) = NEW.chunks AND coalesce(sum(length(data)), 0) = NEW.size AND min(n) = 0 AND max(n) = NEW.chunks - 1 AND sum(length(data) IS NOT CASE WHEN n = NEW.chunks - 1 THEN NEW.size - n * ${FILE_CHUNK} ELSE ${FILE_CHUNK} END) = 0 FROM grids_file_chunks WHERE sha256 = NEW.sha256) IS NOT 1`,
  ),
  cleanup("grids_file_chunks"),
  `CREATE TRIGGER grids_file_chunks_insert BEFORE INSERT ON grids_file_chunks WHEN ${ctx("actor")} IS NULL OR EXISTS (SELECT 1 FROM grids_files WHERE sha256 = NEW.sha256)
    BEGIN SELECT RAISE(ABORT, 'grids:file_immutable'); END`,
  `CREATE TRIGGER grids_file_chunks_conflict BEFORE INSERT ON grids_file_chunks WHEN NOT EXISTS (SELECT 1 FROM grids_files WHERE sha256 = NEW.sha256) AND EXISTS (SELECT 1 FROM grids_file_chunks WHERE sha256 = NEW.sha256 AND n = NEW.n AND data IS NOT NEW.data)
    BEGIN SELECT RAISE(ABORT, 'grids:file_conflict'); END`,
  `CREATE TRIGGER grids_file_chunks_update BEFORE UPDATE ON grids_file_chunks
    BEGIN SELECT RAISE(ABORT, 'grids:file_immutable'); END`,
  `CREATE TRIGGER grids_file_chunks_delete BEFORE DELETE ON grids_file_chunks WHEN ${ctx("actor")} IS NULL OR EXISTS (SELECT 1 FROM grids_files WHERE sha256 = OLD.sha256)
    BEGIN SELECT RAISE(ABORT, 'grids:file_locked'); END`,
];
export const fileTables = [...fileMetadata, archivePayload, ...archiveGuards];

/** A single verified, private object backs each hash in an installed base. Snapshots keep the same immutable id. */
export const objectPayload = `CREATE TABLE grids_file_objects (
  sha256 TEXT PRIMARY KEY CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  object_id TEXT NOT NULL UNIQUE CHECK(length(object_id) = 32 AND object_id NOT GLOB '*[^0-9a-f]*'),
  size INTEGER NOT NULL CHECK(size >= 0)
) STRICT, WITHOUT ROWID`;
export const objectGuards = [
  // An old reader treats every layout except 3 as unfinished and tries to reinstall the embedded tables.
  `CREATE TRIGGER grids_object_layout BEFORE INSERT ON grids_meta WHEN NEW.key = 'file_install'
    BEGIN SELECT RAISE(ABORT, 'grids:unavailable'); END`,
  publication(`NOT EXISTS (SELECT 1 FROM grids_file_objects WHERE sha256 = NEW.sha256 AND size = NEW.size
    AND object_id = (SELECT value FROM grids_meta WHERE key = 'file_publish'))`),
  cleanup("grids_file_objects"),
  `CREATE TRIGGER grids_file_objects_insert BEFORE INSERT ON grids_file_objects BEGIN
    SELECT CASE WHEN ${ctx("actor")} IS NULL OR EXISTS (SELECT 1 FROM grids_files WHERE sha256 = NEW.sha256)
      THEN RAISE(ABORT, 'grids:file_immutable')
      WHEN NEW.size + (SELECT coalesce(sum(size), 0) FROM grids_file_objects) > coalesce((SELECT CAST(value AS INTEGER) FROM grids_meta WHERE key = 'file_room'), -1)
      THEN RAISE(ABORT, 'grids:file_budget') END;
    END`,
  `CREATE TRIGGER grids_file_objects_update BEFORE UPDATE ON grids_file_objects
    BEGIN SELECT RAISE(ABORT, 'grids:file_immutable'); END`,
  `CREATE TRIGGER grids_file_objects_delete BEFORE DELETE ON grids_file_objects WHEN ${ctx("actor")} IS NULL OR EXISTS (SELECT 1 FROM grids_files WHERE sha256 = OLD.sha256)
    BEGIN SELECT RAISE(ABORT, 'grids:file_locked'); END`,
];
export const objectFileTables = [...fileMetadata, objectPayload, ...objectGuards];

/** Indexes keep upload's late-reference guard a lookup instead of a scan over finalised records. */
export const fileIndexes = (t: Table) =>
  t.fields
    .filter((f) => f.type === "file")
    .map((f) => `CREATE INDEX ${q(`grids_${t.name}_${f.name}_file`)} ON ${q(t.name)} (${fileHashSql(q(f.name))})`);

export function fileTableTriggers(t: Table): { name: string; sql: string }[] {
  const files = t.fields.filter((f) => f.type === "file");
  if (!files.length) return [];
  const out: { name: string; sql: string }[] = [];
  for (const f of files) {
    const name = `grids_${t.name}_file_${f.name}`;
    const hash = fileHashSql(`NEW.${q(f.name)}`);
    for (const event of ["INSERT", "UPDATE"])
      out.push({
        name: `${name}_name_${event.toLowerCase()}`,
        sql: `CREATE TRIGGER ${q(`${name}_name_${event.toLowerCase()}`)} BEFORE ${event} ON ${q(t.name)} WHEN ${invalidFileNameSql(`NEW.${q(f.name)}`)}
      BEGIN SELECT RAISE(ABORT, 'grids:file_name:field_${f.name}'); END`,
      });
    for (const event of ["INSERT", "UPDATE"])
      out.push({
        name: `${name}_${event.toLowerCase()}`,
        sql: `CREATE TRIGGER ${q(`${name}_${event.toLowerCase()}`)} BEFORE ${event} ON ${q(t.name)} WHEN ${hash} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM grids_files WHERE sha256 = (${hash}))
      BEGIN SELECT RAISE(ABORT, 'grids:file_missing:field_${f.name}'); END`,
      });
    if (!t.rules.finalise) continue;
    const late = `${name}_late`;
    out.push({
      name: late,
      sql: `CREATE TRIGGER ${q(late)} BEFORE INSERT ON grids_files WHEN NOT EXISTS (SELECT 1 FROM grids_files WHERE sha256 = NEW.sha256) AND EXISTS (SELECT 1 FROM ${q(t.name)} WHERE state = 'final' AND (${fileHashSql(q(f.name))}) = NEW.sha256)
      BEGIN SELECT RAISE(ABORT, 'grids:file_locked'); END`,
    });
  }
  if (!t.rules.finalise) return out;
  const name = `grids_${t.name}_file_lock`;
  out.push({
    name,
    sql: `CREATE TRIGGER ${q(name)} AFTER UPDATE OF state ON ${q(t.name)} WHEN OLD.state = 'draft' AND NEW.state = 'final'
    BEGIN UPDATE grids_files SET locked_at = ${ctx("now")}, locked_by = ${ctx("actor")} WHERE locked_at IS NULL AND sha256 IN (${files.map((f) => `(${fileHashSql(`NEW.${q(f.name)}`)})`).join(", ")}); END`,
  });
  return out;
}

/** Import copies bounded BLOBs through SQLite directly, hashes incrementally, and discards unpublished orphan blocks. */
export function copyFiles(src: Database, out: Database) {
  // length(BLOB) reads SQLite's record header; refuse a hostile oversized cell before materialising its bytes.
  if (
    src
      .query<{ bad: bigint }, []>(
        `SELECT EXISTS (SELECT 1 FROM grids_file_chunks WHERE typeof(data) <> 'blob' OR length(data) > ${FILE_CHUNK}) AS bad`,
      )
      .get()!.bad
  )
    throw new GridsDbError("file block exceeds the transport budget", "import");

  const putChunk = out.query("INSERT INTO grids_file_chunks (sha256, n, data) VALUES (?, ?, ?)");
  const putFile = out.query(
    "INSERT INTO grids_files (sha256, type, size, chunks, created_at, created_by, locked_at, locked_by, claimed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const claimed = src.query("SELECT 1 FROM pragma_table_info('grids_files') WHERE name = 'claimed_at'").get();
  for (const row of src
    .query<Record<string, unknown>, []>(
      `SELECT sha256, type, size, chunks, created_at, created_by, locked_at, locked_by${claimed ? ", claimed_at" : ", NULL AS claimed_at"} FROM grids_files`,
    )
    .iterate()) {
    if (typeof row.sha256 !== "string" || !FILE_HASH.test(row.sha256)) throw new GridsDbError("invalid file hash", "import");
    const size = Number(row.size),
      chunks = Number(row.chunks);
    if (!Number.isSafeInteger(size) || size < 0 || chunks !== Math.max(1, Math.ceil(size / FILE_CHUNK)))
      throw new GridsDbError("invalid file size or chunk count", "import");
    const hash = new Bun.CryptoHasher("sha256");
    let count = 0,
      bytes = 0;
    for (const part of src
      .query<{ n: bigint; data: unknown }, [string]>("SELECT n, data FROM grids_file_chunks WHERE sha256 = ? ORDER BY n")
      .iterate(row.sha256)) {
      if (
        part.n !== BigInt(count) ||
        !(part.data instanceof Uint8Array) ||
        part.data.byteLength !== (count === chunks - 1 ? size - count * FILE_CHUNK : FILE_CHUNK) ||
        count >= chunks
      )
        throw new GridsDbError("invalid file chunks", "import");
      hash.update(part.data);
      bytes += part.data.byteLength;
      putChunk.run(row.sha256, count++, part.data);
    }
    if (count !== chunks || bytes !== size || hash.digest("hex") !== row.sha256)
      throw new GridsDbError("file bytes do not match their metadata", "import");
    const text = (key: string) => {
      const value = row[key];
      if (typeof value !== "string") throw new GridsDbError("invalid file metadata", "import");
      return value;
    };
    const locked = (key: string) => (row[key] === null ? null : text(key));
    putFile.run(
      row.sha256,
      text("type"),
      size,
      chunks,
      text("created_at"),
      text("created_by"),
      locked("locked_at"),
      locked("locked_by"),
      row.claimed_at === null ? null : text("claimed_at"),
    );
  }
}

/** Rebuild locks a tampered export omitted, before importing its generated protection triggers. */
export function lockImportedFiles(out: Database, tables: Table[]) {
  for (const t of tables) {
    if (!t.rules.finalise) continue;
    for (const f of t.fields.filter((f) => f.type === "file")) {
      const match = `state = 'final' AND (${fileHashSql(q(f.name))}) = grids_files.sha256`;
      out.run(
        `UPDATE grids_files SET locked_at = (SELECT finalised_at FROM ${q(t.name)} WHERE ${match} LIMIT 1), locked_by = (SELECT finalised_by FROM ${q(t.name)} WHERE ${match} LIMIT 1) WHERE locked_at IS NULL AND EXISTS (SELECT 1 FROM ${q(t.name)} WHERE ${match})`,
      );
    }
  }
}
