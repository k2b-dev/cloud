import type { Base } from "../model";
import type { BaseView } from "./api";

/**
 * A stored base as the frame shows it: the base sign of Grids (a base has no icon or colour of its own yet), its
 * tables in one group under `tablesLabel`, and no Code pages (slice 10).
 */
export const frameBase = (base: Pick<BaseView, "id" | "name" | "tables">, tablesLabel: string): Base => ({
  id: base.id,
  name: base.name,
  icon: "database",
  groups:
    base.tables.length === 0
      ? []
      : [{ label: tablesLabel, places: base.tables.map((table) => ({ id: table.name, name: table.label, icon: "table" })) }],
  pages: [],
});
