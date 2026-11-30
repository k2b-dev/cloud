import type { Base } from "../model";
import type { BaseView } from "./api";

type Table = BaseView["tables"][number];

/**
 * A base's tables in its groups, in the base's order: the tables in no group first under `ungroupedLabel`, then each
 * group with its tables. A group without a table of the base is left out; so is a table name a group lists that the
 * base no longer has.
 */
export const tableGroups = (base: Pick<BaseView, "tables" | "groups">, ungroupedLabel: string): { label: string; tables: Table[] }[] => {
  const byName = new Map(base.tables.map((table) => [table.name, table]));
  const grouped = new Set(base.groups.flatMap((group) => group.tables));
  const groups = [
    { label: ungroupedLabel, tables: base.tables.filter((table) => !grouped.has(table.name)) },
    ...base.groups.map((group) => ({
      label: group.name,
      tables: group.tables.flatMap((name) => byName.get(name) ?? []),
    })),
  ];
  return groups.filter((group) => group.tables.length > 0);
};

/**
 * A stored base as the frame shows it: the base sign of Grids (a base has no icon or colour of its own yet), its
 * tables in their groups with their counts, and no Code pages (slice 10).
 */
export const frameBase = (base: Pick<BaseView, "id" | "name" | "tables" | "groups">, ungroupedLabel: string): Base => ({
  id: base.id,
  name: base.name,
  icon: "database",
  groups: tableGroups(base, ungroupedLabel).map((group) => ({
    label: group.label,
    places: group.tables.map((table) => ({ id: table.name, name: table.label, icon: "table", count: table.records })),
  })),
  pages: [],
});
