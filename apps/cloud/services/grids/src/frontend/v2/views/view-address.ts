import type { TableListState, TableQuery } from "../table/query";
import type { ViewKind } from "./view-kind";

/** The kinds of a view as the address names them (`art=kacheln`). */
export const ART: Record<ViewKind, string> = { table: "tabelle", tiles: "kacheln", calendar: "kalender" };

type ViewLocation = { view?: string; savedKind: ViewKind; kind: ViewKind; extra?: Record<string, string> };

/**
 * The address of a state of a table's view, for every kind of view and every link a page writes (a kind, an emptied
 * filter, the next week). With an open saved view it names the view and holds the whole state (`stand=eigen`), so a
 * reload, back and forward show the same, also with every filter removed; `art` stays while the view shows another
 * kind than its own.
 */
export function viewAddress(list: TableQuery, state: TableListState, opts: ViewLocation & { path: string }): string {
  const text = viewParams(list, state, opts).toString();
  return text ? `${opts.path}?${text}` : opts.path;
}

/** Search forms and links keep the same view and display kind on reload. */
export function viewParams(list: TableQuery, state: TableListState, opts: ViewLocation): URLSearchParams {
  const params = list.serialize({ ...state, view: opts.view || undefined });
  if (opts.kind !== "table") params.delete("q");
  if (opts.view) params.set("stand", "eigen");
  if (opts.kind !== opts.savedKind) params.set("art", ART[opts.kind]);
  for (const [name, value] of Object.entries(opts.extra ?? {})) params.set(name, value);
  return params;
}
