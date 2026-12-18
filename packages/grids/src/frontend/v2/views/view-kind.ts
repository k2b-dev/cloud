/** The kinds a view of a table can have; the kind switch changes the open view's kind. */
export const VIEW_KINDS = ["table", "tiles", "calendar"] as const;
export type ViewKind = (typeof VIEW_KINDS)[number];

export const kindIcon: Record<ViewKind, string> = { table: "table", tiles: "layout-grid", calendar: "calendar" };

export const unavailableKinds = (calendar: boolean): ViewKind[] => (calendar ? [] : ["calendar"]);

export function kindMenu(
  current: ViewKind,
  unavailable: readonly ViewKind[],
  labels: Record<ViewKind, string>,
  href: (kind: ViewKind) => string,
) {
  return VIEW_KINDS.filter((kind) => kind !== current && !unavailable.includes(kind)).map((kind) => ({
    label: labels[kind],
    icon: kindIcon[kind],
    href: href(kind),
  }));
}

/** A saved view of a table as its head shows it: name, kind and, where known, how many records it holds. */
export type ViewSummary = { id: string; name: string; kind: ViewKind; count?: number };
