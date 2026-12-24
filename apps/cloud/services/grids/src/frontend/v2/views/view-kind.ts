import type { MenuEntry } from "@k2b/ui/v2";

/** The kinds a view of a table can have; the kind switch changes the open view's kind. */
export const VIEW_KINDS = ["table", "tiles", "calendar"] as const;
export type ViewKind = (typeof VIEW_KINDS)[number];

export const kindIcon: Record<ViewKind, string> = { table: "table", tiles: "layout-grid", calendar: "calendar" };

/** The kinds a table cannot show: a calendar needs the field its entries begin at ("Darstellung › Kalender"). */
export const unavailableKinds = (calendar: boolean): readonly ViewKind[] => (calendar ? [] : ["calendar"]);

/** The other kinds the table can show, for the phone bar's "…": the kind switch has no room on the phone. */
export const kindMenu = (view: {
  kind: ViewKind;
  unavailable: readonly ViewKind[];
  labels: Record<ViewKind, string>;
  href: (kind: ViewKind) => string;
}): MenuEntry[] =>
  VIEW_KINDS.filter((kind) => kind !== view.kind && !view.unavailable.includes(kind)).map((kind) => ({
    label: view.labels[kind],
    icon: kindIcon[kind],
    href: view.href(kind),
  }));

/** A saved view of a table as its head shows it: name, kind and, where known, how many records it holds. */
export type ViewSummary = { id: string; name: string; kind: ViewKind; count?: number };
