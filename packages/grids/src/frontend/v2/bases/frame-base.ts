import type { Base, BaseCode } from "../model";
import { GRIDS_ACCENT } from "../paths";
import { kindIcon } from "../views/view-kind";
import type { BaseView } from "./api";
import { baseColor } from "./identity";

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
 * A stored base as the frame shows it: its own sign (icon and colour of the card palette), its
 * tables in their groups with their counts, and its Code as the server read it (`startBaseCode`), when the person sees it.
 */
export const frameBase = (
  base: Pick<BaseView, "id" | "name" | "icon" | "color" | "tables" | "groups">,
  ungroupedLabel: string,
  code?: BaseCode,
): Base => ({
  id: base.id,
  name: base.name,
  icon: base.icon,
  color: baseColor(base.color),
  groups: tableGroups(base, ungroupedLabel).map((group) => ({
    label: group.label,
    // a table's mark in Grids' colour, by the view it opens with, as in the list of the base's home
    places: group.tables.map((table) => ({
      id: table.name,
      name: table.label,
      icon: kindIcon[table.view ?? "table"],
      color: GRIDS_ACCENT,
      count: table.records,
    })),
  })),
  ...(code ? { code } : {}),
});
