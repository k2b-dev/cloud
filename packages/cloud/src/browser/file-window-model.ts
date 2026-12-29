import type { FileProviderEntry, FileProviderEntryPreview } from "../contracts/file-provider";

/** The rules of the "Add files" window that need no screen: what stands where, and what one choice may hold. */

export type WindowEntry = FileProviderEntry & FileProviderEntryPreview;
export type WindowFile = Extract<WindowEntry, { kind: "file" }>;
export type Step = { id: string; name: string; icon?: string };
/** A folder of one application: the way from a place down to it. Without a step it is the application's top level. */
export type Place = { appId: string; steps: readonly Step[] };

/** An entry of the main area. IDs are only unique within one application, so the key names both. */
export type Item = { key: string; appId: string; entry: WindowEntry; place?: Place };

const SEPARATOR = "\u0000";
export const entryKey = (appId: string, id: string) => `${appId}${SEPARATOR}${id}`;
export const placeKey = (place: Place) => entryKey(place.appId, place.steps.at(-1)?.id ?? "");
export const itemOf = (appId: string, entry: WindowEntry): Item => ({ key: entryKey(appId, entry.id), appId, entry });

/** What an application shows in the sidebar: its top-level folders, and whether files lie beside them. */
export type AppPlaces = { folders: Step[]; files: boolean };

export const placesOf = (entries: readonly WindowEntry[]): AppPlaces => ({
  folders: entries.flatMap((entry) =>
    entry.kind === "folder" ? [{ id: entry.id, name: entry.name, ...(entry.icon ? { icon: entry.icon } : {}) }] : [],
  ),
  files: entries.some((entry) => entry.kind === "file"),
});

/** The places in their order. Files of the top level lie behind one more, which also stands for an application without any. */
export const placeList = (appId: string, places: AppPlaces): Place[] => [
  ...places.folders.map((step) => ({ appId, steps: [step] })),
  ...(places.files || places.folders.length === 0 ? [{ appId, steps: [] }] : []),
];

// ── Recent files ──

type Timed = { item: Item; time: number };
/** An entry without a time takes the one before it, because each application lists its newest first. */
const timed = (items: readonly Item[]): Timed[] => {
  let last = items.map((item) => Date.parse(item.entry.updatedAt ?? "")).find((time) => !Number.isNaN(time)) ?? 0;
  return items.map((item) => {
    const own = Date.parse(item.entry.updatedAt ?? "");
    if (!Number.isNaN(own)) last = own;
    return { item, time: last };
  });
};

/** The recent files of every application in one list, newest first; each application keeps its own order at equal times. */
export const mixRecent = (lists: readonly (readonly Item[])[], limit: number): Item[] =>
  lists
    .flatMap(timed)
    .sort((a, b) => b.time - a.time)
    .slice(0, limit)
    .map(({ item }) => item);

/**
 * A new answer for tiles the person may already aim at: every shown tile keeps its place, only its facts are renewed.
 * Files that belong below the shown ones follow at the end; `waiting` counts those that belong between them, which
 * show once the person asks for them.
 */
export const keepOrder = (shown: readonly Item[], next: readonly Item[]): { items: Item[]; waiting: number } => {
  const fresh = new Map(next.map((item) => [item.key, item]));
  const known = new Set(shown.map((item) => item.key));
  const last = next.findLastIndex((item) => known.has(item.key));
  const below = next.slice(last + 1);
  return {
    items: [...shown.map((item) => fresh.get(item.key) ?? item), ...below],
    waiting: next.slice(0, last + 1).filter((item) => !known.has(item.key)).length,
  };
};

// ── Sidebar ──

/** Every application shows at least this many places before "Show all". */
export const LEAST_PLACES = 3;
/** The rows an application holds until it says which places it has: the least places and "Show all". */
export const HELD_ROWS = LEAST_PLACES + 1;

/** The rows of a group that shows at most `most` places; a "Show all" that would hide a single place shows it instead. */
export const groupRows = (count: number, most: number) => (count <= most + 1 ? Math.max(1, count) : most + 1);

/** The most places each application may show so that all groups fit into `height` without scrolling. */
export const fitPlaces = (counts: readonly (number | undefined)[], size: { row: number; head: number; height: number }): number => {
  const needs = (most: number) =>
    counts.reduce<number>((sum, count) => sum + size.head + (count === undefined ? HELD_ROWS : groupRows(count, most)) * size.row, 0);
  const longest = Math.max(0, ...counts.map((count) => count ?? 0));
  let most = LEAST_PLACES;
  while (most < longest && needs(most + 1) <= size.height) most++;
  return most;
};

/** How many of `count` places stand in `rows` rows; the last row says "Show all" when not every one fits. */
export const placesIn = (count: number, rows: number) => (count <= rows ? count : Math.max(0, rows - 1));

// ── Aim ──

/** A press counts only for something that stood at its place at least this long, so it cannot be meant for what was there. */
export const AIM_MS = 300;

/**
 * Remembers since when each entry stands at its place. `frame` names what moves all of them, such as the number of
 * columns; `keys` are the entries in their order. Entries that keep their place keep their time.
 */
export const createPlacement = (now: () => number) => {
  let frame = "";
  let places = new Map<string, { at: number; since: number }>();
  return {
    set(nextFrame: string, keys: readonly string[]) {
      const moved = nextFrame !== frame;
      frame = nextFrame;
      const time = now();
      places = new Map(
        keys.map((key, at) => {
          const before = moved ? undefined : places.get(key);
          return [key, before?.at === at ? before : { at, since: time }];
        }),
      );
    },
    /** Whether the entry stood at its place long enough for a person to aim at it. */
    steady: (key: string) => now() - (places.get(key)?.since ?? Number.NEGATIVE_INFINITY) >= AIM_MS,
  };
};

// ── Selection ──

/** A chosen file: from an application, with the folder it was taken from, or from this device. */
export type Pick = { key: string; name: string; size: number } & (
  | { item: Item & { entry: WindowFile }; from?: Place; file?: undefined }
  | { file: File; item?: undefined; from?: undefined }
);

export type Limits = { multiple: boolean; maxFiles?: number; maxTotalBytes?: number };
export const totalSize = (picks: readonly { size: number }[]) => picks.reduce((sum, pick) => sum + pick.size, 0);

/** Why the files cannot be added together, or `undefined` when they fit. */
export const choiceProblem = (picks: readonly { size: number }[], limits: Limits): "count" | "total" | undefined => {
  const most = limits.multiple ? limits.maxFiles : 1;
  if (most !== undefined && picks.length > most) return "count";
  if (limits.maxTotalBytes !== undefined && totalSize(picks) > limits.maxTotalBytes) return "total";
  return undefined;
};

/** Selects or removes one file; a new one goes to the end, because the caller receives the files in the chosen order. */
export const togglePick = (picks: readonly Pick[], pick: Pick): Pick[] =>
  picks.some((chosen) => chosen.key === pick.key) ? picks.filter((chosen) => chosen.key !== pick.key) : [...picks, pick];

/** Adds files that are not chosen yet, in their order. */
export const addPicks = (picks: readonly Pick[], more: readonly Pick[]): Pick[] => {
  const known = new Set(picks.map((pick) => pick.key));
  return [...picks, ...more.filter((pick) => !known.has(pick.key) && known.add(pick.key))];
};

/** Whether `accept` names only pictures: then other files are hidden and counted instead of shown with a reason. */
export const onlyPictures = (accept: string | undefined): boolean => {
  const tokens = (accept ?? "")
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
  return tokens.length > 0 && tokens.every((token) => /^image\/|^\.(?:jpe?g|png|gif|webp|avif|heic|heif|bmp|tiff?|svg|ico)$/.test(token));
};

// ── Search ──

/** Hits of one application before "Show all". */
export const HITS_SHOWN = 5;

export const searchWords = (query: string) => [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))];
export const nameMatches = (name: string, words: readonly string[]) => {
  const text = name.toLowerCase();
  return words.every((word) => text.includes(word));
};
