import type { Field } from "../../../contracts";

/** The parts of a page that decide which tables' fields the browser gets. */
export type FieldScopeInput = {
  routeKind: string;
  /** Edit mode: field editors, new resources and workflows reach every table. */
  editing: boolean;
  /** The open table of a records page. */
  activeTableId?: string;
  /** A view is open: its query may join tables without a link, so it keeps them all. */
  viewing?: boolean;
  /** The tables of the forms the sidebar opens in place, on every page. */
  sidebarFormTableIds: readonly string[];
  fieldsByTable: Readonly<Record<string, readonly Field[]>>;
};

/** Routes whose view needs only the open table and what the sidebar opens; every other route keeps all tables. */
const SCOPED_ROUTES = new Set(["records", "overview", "empty"]);

const targetOf = (field: Field): string | undefined => {
  const target = (field.config as { targetTableId?: unknown } | null | undefined)?.targetTableId;
  return typeof target === "string" ? target : undefined;
};

/**
 * The tables whose fields a page sends to the browser, or `null` for all of them: on a table, the base's home and an
 * empty base outside edit mode, the open table and the tables of the sidebar's forms, each with every table its links
 * reach (a link shows its target's fields, and those may link further). Edit mode, an open view (its query may join
 * any table), the query, documents, workflows and apps reach every table.
 */
export const fieldTablesForPage = (input: FieldScopeInput): Set<string> | null => {
  if (input.editing || input.viewing || !SCOPED_ROUTES.has(input.routeKind)) return null;
  const keep = new Set<string>();
  const visit = (tableId: string | undefined) => {
    if (!tableId || keep.has(tableId) || !input.fieldsByTable[tableId]) return;
    keep.add(tableId);
    for (const field of input.fieldsByTable[tableId] ?? []) visit(targetOf(field));
  };
  visit(input.activeTableId);
  for (const tableId of input.sidebarFormTableIds) visit(tableId);
  return keep;
};
