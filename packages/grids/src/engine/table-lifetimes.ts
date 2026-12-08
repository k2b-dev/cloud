import type { BaseStore, Statement } from "./store";
import { GridsDbError } from "./store";

/** UUIDs identify incarnations within a generation line; restoring a backup may reactivate one. Audit ranges are inclusive. */
export type TableLifetime = { id: string; name: string; firstAuditId: number; lastAuditId: number | null };
export type TableLifetimePage = { complete: boolean; entries: TableLifetime[]; next: string | null };

const uuid =
  "lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-8' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))";

/** Schema changes from older replicas must not leave the incarnation catalog behind. */
export const tableLifetimeSchemaGuard = `CREATE TRIGGER grids_table_lifetimes_schema BEFORE UPDATE OF value ON grids_meta
    WHEN NEW.key = 'schema' AND (
      EXISTS (SELECT 1 FROM json_each(NEW.value, '$.tables') t WHERE NOT EXISTS
        (SELECT 1 FROM grids_table_lifetimes WHERE name = json_extract(t.value, '$.name') AND last_audit_id IS NULL))
      OR EXISTS (SELECT 1 FROM grids_table_lifetimes l WHERE last_audit_id IS NULL AND NOT EXISTS
        (SELECT 1 FROM json_each(NEW.value, '$.tables') t WHERE json_extract(t.value, '$.name') = l.name)))
    BEGIN SELECT RAISE(ABORT, 'grids:table_identity'); END`;

export const tableLifetimeDdl = [
  `CREATE TABLE grids_table_lifetimes (id TEXT PRIMARY KEY CHECK (length(id) = 36), name TEXT NOT NULL,
    first_audit_id INTEGER NOT NULL CHECK (first_audit_id > 0), last_audit_id INTEGER,
    CHECK (last_audit_id IS NULL OR last_audit_id >= first_audit_id - 1)) STRICT`,
  `CREATE UNIQUE INDEX grids_table_lifetimes_active ON grids_table_lifetimes (name) WHERE last_audit_id IS NULL`,
  `CREATE INDEX grids_table_lifetimes_audit ON grids_table_lifetimes (name, first_audit_id DESC, last_audit_id)
    WHERE last_audit_id IS NULL OR last_audit_id >= first_audit_id`,
  `CREATE TRIGGER grids_table_lifetimes_no_delete BEFORE DELETE ON grids_table_lifetimes
    BEGIN SELECT RAISE(ABORT, 'grids:table_identity'); END`,
  `CREATE TRIGGER grids_table_lifetimes_no_replace BEFORE INSERT ON grids_table_lifetimes
    WHEN EXISTS (SELECT 1 FROM grids_table_lifetimes WHERE id = NEW.id)
    BEGIN SELECT RAISE(ABORT, 'grids:table_identity'); END`,
  `CREATE TRIGGER grids_table_lifetimes_close BEFORE UPDATE ON grids_table_lifetimes
    WHEN NEW.id IS NOT OLD.id OR NEW.name IS NOT OLD.name OR NEW.first_audit_id IS NOT OLD.first_audit_id
      OR OLD.last_audit_id IS NOT NULL OR NEW.last_audit_id IS NULL
    BEGIN SELECT RAISE(ABORT, 'grids:table_identity'); END`,
  tableLifetimeSchemaGuard,
  `CREATE TRIGGER grids_context_identity_install BEFORE UPDATE ON grids_context
    WHEN NEW.actor IS NOT NULL AND EXISTS (SELECT 1 FROM grids_meta WHERE key = 'identity_install')
    BEGIN SELECT RAISE(ABORT, 'grids:unavailable'); END`,
];

export const beginTableLifetime = (name: string, auditId: string): Statement => ({
  sql: `INSERT INTO grids_table_lifetimes (id, name, first_audit_id) VALUES (${uuid}, ?, ${auditId})`,
  params: [name],
});

/** Preview upgrades derive names in their closing transaction, including concurrent installers. */
export const backfillTableLifetimes = (auditId: string): Statement => ({
  sql: `INSERT INTO grids_table_lifetimes (id, name, first_audit_id)
    SELECT ${uuid}, json_extract(t.value, '$.name'), ${auditId}
    FROM json_each((SELECT value FROM grids_meta WHERE key = 'schema'), '$.tables') t
    WHERE NOT EXISTS (SELECT 1 FROM grids_table_lifetimes WHERE name = json_extract(t.value, '$.name') AND last_audit_id IS NULL)`,
});

/** Read the engine incarnation, never the UI's route key, while the service holds its base lock. */
export async function activeTableIdentity(store: BaseStore, name: string): Promise<string> {
  const [row] = await store.query("SELECT id FROM grids_table_lifetimes WHERE name = ? AND last_audit_id IS NULL", [name]);
  if (!row) throw new GridsDbError("the table's incarnation cannot be established", "table_identity");
  return String(row.id);
}

/** Batch scope for a schema change; one query regardless of the number of affected tables. */
export async function activeTableIdentities(store: BaseStore, names: string[]): Promise<Map<string, string>> {
  if (names.length > 1000 || names.some((name) => !/^[a-z][a-z0-9_]{0,62}$/.test(name)))
    throw new GridsDbError("invalid table-incarnation scope", "table_identity");
  const rows = await store.query(
    "SELECT name, id FROM grids_table_lifetimes WHERE last_audit_id IS NULL AND name IN (SELECT value FROM json_each(?))",
    [JSON.stringify(names)],
  );
  const found = new Map<string, string>();
  for (const row of rows) {
    if (typeof row.name !== "string" || typeof row.id !== "string")
      throw new GridsDbError("the table's incarnation cannot be established", "table_identity");
    found.set(row.name, row.id);
  }
  if (names.some((name) => !found.has(name))) throw new GridsDbError("the table's incarnation cannot be established", "table_identity");
  return found;
}

/** Historical attribution is explicit; an unmapped legacy image has no inferred incarnation. */
export async function auditTableIdentity(store: BaseStore, name: string, auditId: number): Promise<string | null> {
  if (!Number.isSafeInteger(auditId) || auditId < 1) throw new GridsDbError("invalid audit ID", "table_identity");
  const [row] = await store.query(
    `SELECT id, last_audit_id FROM grids_table_lifetimes WHERE name = ? AND first_audit_id <= ?
      AND (last_audit_id IS NULL OR last_audit_id >= first_audit_id) ORDER BY first_audit_id DESC LIMIT 1`,
    [name, auditId],
  );
  return row && (row.last_audit_id === null || Number(row.last_audit_id) >= auditId) ? String(row.id) : null;
}

/** Includes removed incarnations. Partial legacy provenance always remains explicit. */
export async function tableLifetimes(store: BaseStore, input: { after?: string; limit?: number } = {}): Promise<TableLifetimePage> {
  const limit = input.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000 || (input.after && !/^[0-9a-f-]{36}$/.test(input.after)))
    throw new GridsDbError("invalid table-incarnation page", "table_identity");
  const rows = await store.query(
    `SELECT t.*, m.provenance FROM
      (SELECT (SELECT value FROM grids_meta WHERE key = 'table_lifetimes') AS provenance) m
      LEFT JOIN (SELECT id, name, first_audit_id, last_audit_id FROM grids_table_lifetimes
        WHERE id > ? ORDER BY id LIMIT ?) t ON 1 ORDER BY t.id`,
    [input.after ?? "", limit + 1],
  );
  // The left join retains provenance even on an empty page, in the same statement.
  const found = rows.filter((row) => row.id !== null);
  const entries = found.slice(0, limit).map((row) => ({
    id: String(row.id),
    name: String(row.name),
    firstAuditId: Number(row.first_audit_id),
    lastAuditId: row.last_audit_id === null ? null : Number(row.last_audit_id),
  }));
  return { complete: rows[0]?.provenance === "1", entries, next: found.length > limit ? entries.at(-1)!.id : null };
}
