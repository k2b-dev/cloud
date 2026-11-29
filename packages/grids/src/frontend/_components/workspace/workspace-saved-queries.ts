import { compileViewSource } from "./workspace-records-query";
import type { WorkspaceCatalog } from "./workspace-state-model";

/**
 * The saved queries of a base: its readable views whose source groups or aggregates, in the order of the catalog
 * (tables, then their views). They are the tabs of the query screen. Each source compiles in memory against the
 * catalog the page already holds; nothing is read for it.
 */
export const savedQueryViewIds = (catalog: WorkspaceCatalog): string[] =>
  catalog.tables
    .filter((table) => !table.deletedAt)
    .flatMap((table) =>
      (catalog.viewsByTable[table.id] ?? []).filter((view) => {
        if (view.deletedAt) return false;
        const compiled = compileViewSource(catalog, table, view);
        return compiled.ok && compiled.kind === "queryResult";
      }),
    )
    .map((view) => view.id);
