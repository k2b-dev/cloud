import type { Statement } from "./store";
import { GridsDbError } from "./store";

/**
 * Views a table keeps: each is a tab in the table's head, and a head holds a bounded number. The bound holds in the
 * insert itself, so views made at the same moment cannot pass it together.
 */
export const VIEWS_PER_TABLE = 50;

export type OwnOperation =
  | { kind: "template.code.set"; table: string; value: unknown }
  | { kind: "view.create"; table: string; name: string; viewKind: "table" | "tiles" | "calendar"; config: unknown }
  | { kind: "view.update"; table: string; id: number; name: string; config: unknown }
  | { kind: "view.delete"; table: string; id: number }
  | { kind: "display.set"; table: string; value: unknown }
  | { kind: "display.delete"; table: string };

const json = (value: unknown) => {
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new GridsDbError("metadata must be JSON", "statement");
  return encoded;
};

/** Values only: callers cannot name an engine table, metadata key or SQL expression. */
export function ownStatement(op: OwnOperation): Statement {
  switch (op.kind) {
    case "template.code.set":
      return {
        sql: "INSERT INTO grids_meta (key, value) VALUES ('template_code', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        params: [json(op.value)],
      };
    case "view.create":
      // a table that keeps its bound of views already returns no row: the caller says the table is full
      return {
        sql: `INSERT INTO grids_views (table_name, name, kind, config) SELECT ?, ?, ?, ? WHERE (SELECT count(*) FROM grids_views WHERE table_name = ?) < ${VIEWS_PER_TABLE} RETURNING id, config`,
        params: [op.table, op.name, op.viewKind, json(op.config), op.table],
        mode: "query",
      };
    case "view.update":
      return {
        sql: "UPDATE grids_views SET name = ?, config = ? WHERE table_name = ? AND id = ?",
        params: [op.name, json(op.config), op.table, op.id],
      };
    case "view.delete":
      return { sql: "DELETE FROM grids_views WHERE table_name = ? AND id = ?", params: [op.table, op.id] };
    case "display.set":
      return {
        sql: "INSERT INTO grids_meta (key, value) VALUES ('display:' || ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        params: [op.table, json(op.value)],
      };
    case "display.delete":
      return { sql: "DELETE FROM grids_meta WHERE key = 'display:' || ?", params: [op.table] };
    default:
      throw new GridsDbError("unknown metadata operation", "statement");
  }
}
