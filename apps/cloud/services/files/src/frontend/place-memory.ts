/**
 * Where somebody stood in each entry of this tab's history, so Back, Forward and a reload come back to the same place
 * and the same focus. Only IDs are kept. The table keeps its own place under the same name (`restoreKey`).
 */
export type Spot = {
  /** The entry with the focus and then its neighbors, which take its place when it is gone. */
  focus: readonly string[];
  /** Tiles only: the first entry in sight with its neighbors, and how far its upper edge stands below the window's. */
  top: { ids: readonly string[]; at: number } | null;
};

const KEY = "files:places";
/** As many as a browser keeps entries in a tab's history. */
const KEPT = 50;
/** What an entry of the history holds of this page. */
const STATE = "files";

const isIds = (value: unknown): value is string[] => Array.isArray(value) && value.every((id) => typeof id === "string");
const isSpot = (value: unknown): value is Spot => {
  if (!value || typeof value !== "object" || !("focus" in value) || !("top" in value) || !isIds(value.focus)) return false;
  const { top } = value;
  if (top === null) return true;
  return !!top && typeof top === "object" && "ids" in top && isIds(top.ids) && "at" in top && typeof top.at === "number";
};
const read = (): [visit: string, spot: Spot][] => {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
    return Array.isArray(stored)
      ? stored.filter((entry) => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" && isSpot(entry[1]))
      : [];
  } catch {
    return [];
  }
};

export const placeMemory = {
  get: (visit: string): Spot | null => read().find(([key]) => key === visit)?.[1] ?? null,
  set(visit: string, spot: Spot) {
    try {
      const others = read().filter(([key]) => key !== visit);
      sessionStorage.setItem(KEY, JSON.stringify([[visit, spot], ...others].slice(0, KEPT)));
    } catch {
      // Without room or permission for it a list starts at its first row again; nothing is lost.
    }
  },
};

/** An entry ID with the ones after it and before it, nearest first, so a lost one gives its place to a neighbor. */
export const withNeighbors = (ids: readonly string[], id: string): string[] => {
  const at = ids.indexOf(id);
  if (at < 0) return [id];
  return [...ids.slice(at, at + 4), ...ids.slice(Math.max(0, at - 3), at).reverse()];
};

/** Names one stay in one list: every entry of the history has its own, also when two show the same folder. */
export const newVisit = () => Math.random().toString(36).slice(2, 12);
export const visitState = (visit: string) => ({ [STATE]: visit });
export const visitOf = (state: unknown): string | null => {
  if (!state || typeof state !== "object" || !(STATE in state)) return null;
  const visit = (state as Record<string, unknown>)[STATE];
  return typeof visit === "string" ? visit : null;
};
