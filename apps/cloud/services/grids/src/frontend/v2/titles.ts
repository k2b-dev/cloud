import type { LayoutBreadcrumb } from "@k2b/cloud/ssr/layout-runtime";
import { v2Paths } from "./paths";

// The title arrays of pages below a table or a base. The shell derives the way up from them by its one rule: on the
// phone its bar names the page above ("‹ Rechnungen") in the title's place; the last entry stays the document's title.

/** A page below a table, such as a record or the table's configuration. */
export const belowTable = (base: string, table: { id: string; name: string }, title: string): LayoutBreadcrumb[] => [
  { title: table.name, href: v2Paths.table(base, table.id) },
  { title },
];

/** A page below a base, such as its settings or its trash. */
export const belowBase = (base: { id: string; name: string }, title: string): LayoutBreadcrumb[] => [
  { title: base.name, href: v2Paths.base(base.id) },
  { title },
];
