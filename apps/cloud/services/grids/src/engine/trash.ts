import type { Row } from "./base";
import { fileHashSql } from "./files";
import type { BaseSchema } from "./model";
import { GridsDbError, type Statement } from "./store";

export type DeletionStamp = { deletionId: string; deletedAt: string; deletedBy: string };
export type TrashedRow = { record: Row; deletion: DeletionStamp };

const lit = (text: string) => `'${text.replace(/'/g, "''")}'`;
const actor = "(SELECT actor FROM grids_context WHERE id = 1)";
const now = "(SELECT now FROM grids_context WHERE id = 1)";

/** A transaction-private capability, never accepted through caller SQL. */
export const restoreAllowed = (table: string) =>
  `EXISTS (SELECT 1 FROM grids_trash d WHERE d.table_name = ${lit(table)} AND d.row_id = NEW.id
    AND d.deletion_id = (SELECT value FROM grids_meta WHERE key = 'trash_restore')
    AND NEW.revision = d.revision + 1
    AND NEW.created_at IS json_extract(d.record, '$.created_at')
    AND NEW.created_by IS json_extract(d.record, '$.created_by'))`;

export const tombstone = (alias: string) =>
  `json_object('id', ${alias}.row_id, 'revision', ${alias}.revision, '_trash', json_object('deletionId', ${alias}.deletion_id, 'deletedAt', ${alias}.deleted_at, 'deletedBy', ${alias}.deleted_by))`;

export const trashInstallGuard =
  "CREATE TRIGGER grids_context_trash_install BEFORE UPDATE ON grids_context WHEN NEW.actor IS NOT NULL AND EXISTS (SELECT 1 FROM grids_meta WHERE key = 'trash_install') BEGIN SELECT RAISE(ABORT, 'grids:unavailable'); END";

/** Derived references protect a trash snapshot independently of its retained audit images. */
export const trashFileRefs = (where: string) => `INSERT OR IGNORE INTO grids_file_trash_refs (sha256, deletion_id)
  SELECT (${fileHashSql("j.atom")}), d.deletion_id FROM grids_trash d, json_tree(d.record) j
  WHERE ${where} AND j.type = 'text' AND (${fileHashSql("j.atom")}) IS NOT NULL`;

/** Nobody edits a trashed record. */
const TRASH_KEEP = "CREATE TRIGGER grids_trash_update BEFORE UPDATE ON grids_trash BEGIN SELECT RAISE(ABORT, 'grids:trash'); END";

/** What a schema change takes from the stored records of a table: whole fields, and columns of its lists. */
export type RemovedValues = { table: string; fields: string[]; columns: { list: string; names: string[] }[] };

/**
 * The trash keeps whole records, so these values leave it in the same change: restoring a record would otherwise put
 * them into a later field of the same name. Revision and deletion stamps stay. The guard against edits steps aside for
 * these statements, and the files a snapshot protects are counted again from what is left of it.
 */
export const trashWithout = (removed: RemovedValues[]): Statement[] =>
  removed.length
    ? [
        { sql: "DROP TRIGGER grids_trash_update" },
        ...removed.flatMap(({ table, fields, columns }): Statement[] => [
          ...(fields.length
            ? [
                {
                  sql: `UPDATE grids_trash SET record = json_remove(record, ${fields.map(() => "?").join(", ")}) WHERE table_name = ?`,
                  params: [...fields.map((name) => `$.${name}`), table],
                },
              ]
            : []),
          ...columns.map(({ list, names }) => ({
            sql: `UPDATE grids_trash SET record = json_set(record, ?, json((SELECT json_group_array(json_remove(j.value, ${names.map(() => "?").join(", ")})) FROM json_each(grids_trash.record, ?) j)))
              WHERE table_name = ? AND json_type(record, ?) = 'array'`,
            params: [`$.${list}`, ...names.map((name) => `$.${name}`), `$.${list}`, table, `$.${list}`],
          })),
          {
            sql: "DELETE FROM grids_file_trash_refs WHERE deletion_id IN (SELECT deletion_id FROM grids_trash WHERE table_name = ?)",
            params: [table],
          },
          { sql: trashFileRefs("d.table_name = ?"), params: [table] },
        ]),
        { sql: TRASH_KEEP },
      ]
    : [];

/** Keep the existing audit op set; the reserved _trash image distinguishes trash, restore and purge. */
export const trashTables = (auditId: string): string[] => [
  trashInstallGuard,
  `CREATE TRIGGER grids_context_trash BEFORE UPDATE ON grids_context WHEN NEW.actor IS NOT NULL AND EXISTS (SELECT 1 FROM grids_meta WHERE key = 'trashed') BEGIN SELECT RAISE(ABORT, 'grids:trashed'); END`,
  `CREATE TABLE grids_trash (table_name TEXT NOT NULL, row_id INTEGER NOT NULL CHECK (row_id > 0),
    deletion_id TEXT NOT NULL UNIQUE, deleted_at TEXT NOT NULL, deleted_by TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0), record TEXT NOT NULL CHECK (json_valid(record)),
    PRIMARY KEY (table_name, row_id), CHECK (json_extract(record, '$.id') IS row_id),
    CHECK (json_extract(record, '$.revision') IS revision), CHECK (json_extract(record, '$.state') IS NOT 'final')) STRICT`,
  `CREATE TABLE grids_file_trash_refs (sha256 TEXT NOT NULL, deletion_id TEXT NOT NULL, PRIMARY KEY (sha256, deletion_id)) STRICT, WITHOUT ROWID`,
  `CREATE INDEX grids_file_trash_deletion ON grids_file_trash_refs (deletion_id, sha256)`,
  `CREATE TRIGGER grids_file_trash_insert AFTER INSERT ON grids_trash BEGIN ${trashFileRefs("d.deletion_id = NEW.deletion_id")}; END`,
  `CREATE TRIGGER grids_file_trash_delete AFTER DELETE ON grids_trash BEGIN DELETE FROM grids_file_trash_refs WHERE deletion_id = OLD.deletion_id; END`,
  `CREATE TRIGGER grids_trash_insert BEFORE INSERT ON grids_trash WHEN ${actor} IS NULL OR NEW.deleted_by IS NOT ${actor}
    OR NEW.deleted_at IS NOT ${now} OR EXISTS (SELECT 1 FROM grids_trash WHERE table_name = NEW.table_name AND row_id = NEW.row_id OR deletion_id = NEW.deletion_id)
    BEGIN SELECT RAISE(ABORT, 'grids:trash'); END`,
  TRASH_KEEP,
  `CREATE TRIGGER grids_trash_delete BEFORE DELETE ON grids_trash WHEN ${actor} IS NULL OR NOT EXISTS (
    SELECT 1 FROM grids_meta WHERE key IN ('trash_restore','trash_purge') AND value = OLD.deletion_id)
    BEGIN SELECT RAISE(ABORT, 'grids:trash'); END`,
  `CREATE TRIGGER grids_trash_purge AFTER DELETE ON grids_trash WHEN OLD.deletion_id = (SELECT value FROM grids_meta WHERE key = 'trash_purge') BEGIN
    INSERT INTO grids_audit (id, at, actor, table_name, row_id, op, before, after)
    VALUES (${auditId}, ${now}, ${actor}, OLD.table_name, OLD.row_id, 'delete', ${tombstone("OLD")}, NULL); END`,
  `CREATE TRIGGER grids_migrations_trash BEFORE INSERT ON grids_migrations WHEN EXISTS (
    SELECT 1 FROM json_each(NEW.steps) s JOIN grids_trash d ON d.table_name = json_extract(s.value, '$.table')
    WHERE json_extract(s.value, '$.kind') = 'remove_table') BEGIN SELECT RAISE(ABORT, 'grids:trash_schema'); END`,
];

/** A fresh UUID per row, including a multi-row SQL DELETE at a frozen clock. */
export const DELETION_ID =
  "lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-8' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))";

export function decodeTrash(row: Row, schema: BaseSchema): TrashedRow {
  const record: Row = JSON.parse(String(row.record));
  const table = schema.tables.find((t) => t.name === row.table_name);
  if (!table) throw new GridsDbError("the trashed record's table is missing", "trash_schema");
  return {
    record,
    deletion: { deletionId: String(row.deletion_id), deletedAt: String(row.deleted_at), deletedBy: String(row.deleted_by) },
  };
}
