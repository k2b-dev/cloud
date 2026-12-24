import { type BaseStore, GridsDbError } from "./store";

type AuditOperation = "insert" | "update" | "delete";
/** Metadata only: even a multi-megabyte stored image does not enlarge an inventory page. */
export type AuditImageEntry = {
  auditId: number;
  table: string;
  tableId: string | null;
  recordId: number;
  at: string;
  operation: AuditOperation;
  images: { before: boolean; after: boolean };
  /** The next event of this record in this incarnation, within the review's audit head. */
  successor: { auditId: number; at: string; operation: AuditOperation } | null;
};
export type AuditImagePage = {
  /** A catalog with partial provenance, or an unattributed entry, never authorizes destruction. */
  complete: boolean;
  throughAuditId: number;
  /** Object and generation evidence, carried unchanged with the head on every continuation. */
  binding: string;
  entries: AuditImageEntry[];
  next: number | null;
};

function operation(value: unknown): AuditOperation {
  if (value === "insert" || value === "update" || value === "delete") return value;
  throw new GridsDbError("invalid audit operation", "range");
}

/**
 * Read under the service's base lock, from the exact object being reviewed. Carry throughAuditId and binding to
 * subsequent pages: later writes cannot extend the review, and a restore or regenerated object invalidates it.
 * This inventory grants no erasure authority and computes no expiry from caller-supplied dates.
 */
export async function auditImageInventory(
  store: BaseStore,
  input: { after?: number; throughAuditId?: number; binding?: string; limit?: number; auditIds?: number[] } = {},
): Promise<AuditImagePage> {
  const after = input.after ?? 0;
  const limit = input.limit ?? 100;
  if (
    !Number.isSafeInteger(after) ||
    after < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 1000 ||
    (input.throughAuditId !== undefined && (!Number.isSafeInteger(input.throughAuditId) || input.throughAuditId < after)) ||
    (input.auditIds !== undefined &&
      (input.auditIds.length < 1 || input.auditIds.length > 20 || input.auditIds.some((id) => !Number.isSafeInteger(id) || id < 1))) ||
    ((input.after !== undefined || input.throughAuditId !== undefined || input.binding !== undefined) &&
      (input.throughAuditId === undefined || typeof input.binding !== "string"))
  )
    throw new GridsDbError("invalid audit-image page", "range");

  // Limit the PK page before resolving lineage. Successor probes use grids_audit_row, never a window over all
  // history. Include metadata-only entries: they can still be the event that superseded a retained image.
  const rows = await store.query(
    `WITH head AS (SELECT coalesce(max(id), 0) AS actual FROM grids_audit),
      scope AS (SELECT actual, coalesce(?, actual) AS through_id,
        (SELECT value FROM grids_meta WHERE key = 'table_lifetimes') AS provenance,
        coalesce((SELECT value FROM grids_meta WHERE key = 'audit_floor'), '0') AS audit_floor,
        coalesce((SELECT max(version) FROM grids_migrations), 0) AS migration_version FROM head),
      page AS MATERIALIZED (SELECT id, table_name, row_id, at, op, typeof(before) <> 'null' AS has_before,
        typeof(after) <> 'null' AS has_after FROM grids_audit
        WHERE id > ? AND id <= (SELECT through_id FROM scope)
          ${input.auditIds ? "AND id IN (SELECT value FROM json_each(?))" : ""} ORDER BY id LIMIT ?)
    SELECT s.*, p.*, l.id AS table_id, n.id AS next_id, n.at AS next_at, n.op AS next_op
      FROM scope s LEFT JOIN page p ON 1
      LEFT JOIN grids_table_lifetimes l ON l.id = (
        SELECT id FROM grids_table_lifetimes WHERE name = p.table_name AND first_audit_id <= p.id
          AND (last_audit_id IS NULL OR last_audit_id >= first_audit_id)
          ORDER BY first_audit_id DESC LIMIT 1)
        AND (l.last_audit_id IS NULL OR l.last_audit_id >= p.id)
      LEFT JOIN grids_audit n ON n.id = (
        SELECT id FROM grids_audit WHERE table_name = p.table_name AND row_id = p.row_id AND id > p.id
          AND id <= min(s.through_id, coalesce(l.last_audit_id, s.through_id)) AND l.id IS NOT NULL
          ORDER BY id LIMIT 1)
      ORDER BY p.id`,
    [input.throughAuditId ?? null, after, ...(input.auditIds ? [JSON.stringify(input.auditIds)] : []), limit + 1],
  );
  const state = rows[0];
  const binding = JSON.stringify([store.name, state?.audit_floor, state?.migration_version]);
  if (
    !state ||
    Number(state.through_id) > Number(state.actual) ||
    after > Number(state.through_id) ||
    (input.binding !== undefined && input.binding !== binding)
  )
    throw new GridsDbError("the audit-image review head is no longer available", "range");
  const found = rows.filter((row) => row.id !== null);
  const entries = found.slice(0, limit).map(
    (row): AuditImageEntry => ({
      auditId: Number(row.id),
      table: String(row.table_name),
      tableId: row.table_id === null ? null : String(row.table_id),
      recordId: Number(row.row_id),
      at: String(row.at),
      operation: operation(row.op),
      images: { before: Boolean(row.has_before), after: Boolean(row.has_after) },
      successor: row.next_id === null ? null : { auditId: Number(row.next_id), at: String(row.next_at), operation: operation(row.next_op) },
    }),
  );
  return {
    complete: state.provenance === "1" && entries.every((entry) => entry.tableId !== null),
    throughAuditId: Number(state.through_id),
    binding,
    entries,
    next: found.length > limit ? entries.at(-1)!.auditId : null,
  };
}
