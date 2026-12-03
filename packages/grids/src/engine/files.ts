import type { Database } from "bun:sqlite";
import type { Table } from "./model";
import { GridsDbError } from "./store";

/** 384 KiB of bytes becomes 768 KiB of hex, below rsql's 1 MiB request and 4 MiB response limits. */
export const FILE_CHUNK = 384 * 1024;
export type FileInput = { sha256: string; type: string; size: number; chunks: number };
export type FileMetadata = FileInput & { createdAt: string; createdBy: string; lockedAt: string | null; lockedBy: string | null };
export const FILE_HASH = /^[0-9a-f]{64}$/;
const q = (name: string) => `"${name.replaceAll('"', '""')}"`;
const ctx = (name: string) => `(SELECT ${name} FROM grids_context WHERE id = 1)`;

/** Canonical managed references; old opaque values remain outside this storage contract. */
export function parseFileRef(value: unknown): { sha256: string; name: string } | null {
  if (typeof value !== "string") return null;
  const match = /^file:([0-9a-f]{64}):(.*)$/s.exec(value);
  if (!match || !match[2] || [...match[2]].length > 255 || /[\x00-\x1f\x7f/\\]/.test(match[2])) return null;
  return { sha256: match[1]!, name: match[2] };
}
const filePrefixSql = (v: string) =>
  `substr(${v}, 1, 5) = 'file:' AND substr(${v}, 70, 1) = ':' AND length(substr(${v}, 6, 64)) = 64 AND substr(${v}, 6, 64) NOT GLOB '*[^0-9a-f]*'`;
export const invalidFileNameSql = (v: string) =>
  `(${filePrefixSql(v)}) AND (length(substr(${v}, 71)) NOT BETWEEN 1 AND 255 OR instr(${v}, char(0)) > 0 OR substr(${v}, 71) GLOB ('*[' || char(1) || '-' || char(31) || char(127) || '/\\]*'))`;
export const fileHashSql = (v: string) => `CASE WHEN (${filePrefixSql(v)}) AND NOT (${invalidFileNameSql(v)}) THEN substr(${v}, 6, 64) END`;

/** Retained audit references include fields and tables absent from the current schema. */
export const auditFileRefs = (where: string) => `INSERT OR IGNORE INTO grids_file_audit_refs (sha256, audit_id)
  SELECT (${fileHashSql("j.atom")}), a.id FROM grids_audit a, json_tree(CASE WHEN json_valid(a.before) THEN a.before ELSE NULL END) j
  WHERE ${where} AND j.type = 'text' AND (${fileHashSql("j.atom")}) IS NOT NULL
  UNION SELECT (${fileHashSql("j.atom")}), a.id FROM grids_audit a, json_tree(CASE WHEN json_valid(a.after) THEN a.after ELSE NULL END) j
  WHERE ${where} AND j.type = 'text' AND (${fileHashSql("j.atom")}) IS NOT NULL`;

/** Engine-owned schema. A header is published only after all of its immutable BLOB chunks exist. */
export const fileTables = [
  `CREATE TABLE grids_files (sha256 TEXT PRIMARY KEY CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
    type TEXT NOT NULL CHECK (length(type) BETWEEN 1 AND 129),
    size INTEGER NOT NULL CHECK (size >= 0),
    chunks INTEGER NOT NULL CHECK (chunks = max(1, (size + ${FILE_CHUNK - 1}) / ${FILE_CHUNK})),
    created_at TEXT NOT NULL, created_by TEXT NOT NULL,
    locked_at TEXT, locked_by TEXT, CHECK ((locked_at IS NULL) = (locked_by IS NULL))) STRICT`,
  `CREATE TABLE grids_file_uploads (sha256 TEXT PRIMARY KEY, started_at TEXT NOT NULL, started_by TEXT NOT NULL) STRICT`,
  `CREATE INDEX grids_file_uploads_age ON grids_file_uploads (started_at, sha256)`,
  `CREATE TABLE grids_file_audit_refs (sha256 TEXT NOT NULL, audit_id INTEGER NOT NULL, PRIMARY KEY (sha256, audit_id)) STRICT, WITHOUT ROWID`,
  `CREATE TRIGGER grids_file_audit_insert AFTER INSERT ON grids_audit BEGIN ${auditFileRefs("a.id = NEW.id")}; END`,
  // Blocks precede their header while an upload is in progress, so this deliberately has no foreign key.
  `CREATE TABLE grids_file_chunks (sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
    n INTEGER NOT NULL CHECK (n >= 0), data BLOB NOT NULL CHECK (length(data) <= ${FILE_CHUNK}),
    PRIMARY KEY (sha256, n)) STRICT, WITHOUT ROWID`,
  `CREATE TRIGGER grids_files_insert BEFORE INSERT ON grids_files BEGIN
    SELECT CASE WHEN ${ctx("actor")} IS NULL OR NEW.created_by IS NOT ${ctx("actor")} OR NEW.created_at IS NOT ${ctx("now")} OR NEW.locked_at IS NOT NULL OR NEW.locked_by IS NOT NULL THEN RAISE(ABORT, 'grids:stamp')
      WHEN EXISTS (SELECT 1 FROM grids_files WHERE sha256 = NEW.sha256) THEN RAISE(ABORT, 'grids:file_immutable')
      WHEN (SELECT count(*) = NEW.chunks AND coalesce(sum(length(data)), 0) = NEW.size AND min(n) = 0 AND max(n) = NEW.chunks - 1 AND sum(length(data) IS NOT CASE WHEN n = NEW.chunks - 1 THEN NEW.size - n * ${FILE_CHUNK} ELSE ${FILE_CHUNK} END) = 0 FROM grids_file_chunks WHERE sha256 = NEW.sha256) IS NOT 1 THEN RAISE(ABORT, 'grids:file_incomplete') END;
    END`,
  `CREATE TRIGGER grids_files_update BEFORE UPDATE ON grids_files WHEN OLD.locked_at IS NOT NULL OR
    NEW.sha256 IS NOT OLD.sha256 OR NEW.type IS NOT OLD.type OR NEW.size IS NOT OLD.size OR NEW.chunks IS NOT OLD.chunks OR NEW.created_at IS NOT OLD.created_at OR NEW.created_by IS NOT OLD.created_by OR
    ${ctx("actor")} IS NULL OR NEW.locked_at IS NOT ${ctx("now")} OR NEW.locked_by IS NOT ${ctx("actor")}
    BEGIN SELECT RAISE(ABORT, 'grids:file_locked'); END`,
  `CREATE TRIGGER grids_files_delete BEFORE DELETE ON grids_files WHEN ${ctx("actor")} IS NULL OR OLD.locked_at IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'grids:file_locked'); END`,
  `CREATE TRIGGER grids_file_chunks_insert BEFORE INSERT ON grids_file_chunks WHEN ${ctx("actor")} IS NULL OR EXISTS (SELECT 1 FROM grids_files WHERE sha256 = NEW.sha256)
    BEGIN SELECT RAISE(ABORT, 'grids:file_immutable'); END`,
  `CREATE TRIGGER grids_file_chunks_conflict BEFORE INSERT ON grids_file_chunks WHEN NOT EXISTS (SELECT 1 FROM grids_files WHERE sha256 = NEW.sha256) AND EXISTS (SELECT 1 FROM grids_file_chunks WHERE sha256 = NEW.sha256 AND n = NEW.n AND data IS NOT NEW.data)
    BEGIN SELECT RAISE(ABORT, 'grids:file_conflict'); END`,
  `CREATE TRIGGER grids_files_cleanup AFTER DELETE ON grids_files BEGIN
    DELETE FROM grids_file_chunks WHERE sha256 = OLD.sha256;
    DELETE FROM grids_file_uploads WHERE sha256 = OLD.sha256;
    END`,
  `CREATE TRIGGER grids_files_publish AFTER INSERT ON grids_files BEGIN
    DELETE FROM grids_file_uploads WHERE sha256 = NEW.sha256;
    END`,
  `CREATE TRIGGER grids_file_chunks_update BEFORE UPDATE ON grids_file_chunks
    BEGIN SELECT RAISE(ABORT, 'grids:file_immutable'); END`,
  `CREATE TRIGGER grids_file_chunks_delete BEFORE DELETE ON grids_file_chunks WHEN ${ctx("actor")} IS NULL OR EXISTS (SELECT 1 FROM grids_files WHERE sha256 = OLD.sha256)
    BEGIN SELECT RAISE(ABORT, 'grids:file_locked'); END`,
];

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
    "INSERT INTO grids_files (sha256, type, size, chunks, created_at, created_by, locked_at, locked_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const row of src
    .query<Record<string, unknown>, []>("SELECT sha256, type, size, chunks, created_at, created_by, locked_at, locked_by FROM grids_files")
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
    putFile.run(row.sha256, text("type"), size, chunks, text("created_at"), text("created_by"), locked("locked_at"), locked("locked_by"));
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
