/**
 * The address of a note's history: the note's own address with the time of the version that is shown, such as
 * `…/notes/Ab12Cd?history=2026-12-18T09:40:12.123Z`. The mode and the sidebar's filter stay beside it. A time outlives
 * its version: once the version is gone, the address still says which one is the nearest. Words that no version holds yet
 * have no such time, so their address asks for the newest state.
 */
export const HISTORY_PARAM = "history";
/** The newest state of the note, for a link that opens the history itself. */
export const HISTORY_NOW = "now";

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;

/** What the address asks for: a time, the newest state, or a version that no time is known for; null without a history. */
export type HistoryTarget = { kind: "now" } | { kind: "at"; at: string } | { kind: "unknown" };

export const historyTarget = (value: string | null | undefined): HistoryTarget | null => {
  if (value === null || value === undefined) return null;
  if (value === HISTORY_NOW || value === "") return { kind: "now" };
  return TIME.test(value) && Number.isFinite(Date.parse(value)) ? { kind: "at", at: new Date(value).toISOString() } : { kind: "unknown" };
};

/** What the address says for a row of the history. */
export const historyAddressOf = (row: { versionId: string | null; at: string }): string => (row.versionId ? row.at : HISTORY_NOW);

const changed = (href: string, change: (params: URLSearchParams) => void): string => {
  const absolute = /^[a-z][a-z\d+.-]*:/i.test(href);
  const url = new URL(href, "https://notebooks.invalid");
  change(url.searchParams);
  // The colons of a time stay readable in the address.
  const query = url.searchParams.toString().replaceAll("%3A", ":");
  return `${absolute ? url.origin : ""}${url.pathname}${query ? `?${query}` : ""}${url.hash}`;
};

export const withHistory = (href: string, at: string): string => changed(href, (params) => params.set(HISTORY_PARAM, at));
export const withoutHistory = (href: string): string =>
  href.includes(`${HISTORY_PARAM}=`) ? changed(href, (params) => params.delete(HISTORY_PARAM)) : href;

/** The note an address shows the history of, and what it asks for; null for every other address. */
export const historyOf = (href: string, notebookId: string): { noteId: string; value: string } | null => {
  const url = new URL(href, "https://notebooks.invalid");
  const value = url.searchParams.get(HISTORY_PARAM);
  const match = /^\/app\/notebooks\/([^/]+)\/notes\/([0-9A-Za-z]{6})\/?$/.exec(url.pathname);
  return value !== null && match?.[1] === notebookId ? { noteId: match[2]!, value } : null;
};
