import type { BaseSummary, BasesResult, FileEntry, MarkedEntry } from "../../contracts";

// What the server loads for "Zuletzt" and the island draws; plain types, so the loader needs no browser code.

/** A change someone else made since yesterday, as the server picked it from the first Activity page. */
export type StartNews = {
  id: string;
  actor: { kind: "user" | "visitor" | "system" | "observed"; name: string | null };
  action: string;
  name: string;
  directory: boolean;
  /** Where the thing is now, for its link; null when it is no longer reachable (moved away, deleted). */
  target: { baseId: string; path: string } | null;
  time: string;
  /** Several uploads into one folder (`name`, `target`) as one line, with the pictures of the first files. */
  upload?: { baseId: string; files: FileEntry[] };
};

/** A thing this person opened or changed lately, and what they did with it last: `opened` or the change's deed. */
export type StartRow = { base: MarkedEntry["base"]; entry: FileEntry; what: string; time: string };

export type FilesStartProps = {
  /** Exclude one's own activity when retrying the news column. */
  self?: string | null;
  bases: BaseSummary[];
  /** Storage areas that could not be read: they say so above the lists, so a storage never vanishes silently. */
  issues: BasesResult["issues"];
  /** null means the initial read failed. An empty array is a successful, empty result. */
  favorites: MarkedEntry[] | null;
  /**
   * How many favorites there are, known when all of them were checked: on `?favorites=all`, or when they all fit the
   * first row. null otherwise: "Favoriten" and "Alle anzeigen" then stand without a number.
   */
  favoriteCount: number | null;
  /** The address asked for every favorite (`?favorites=all`); otherwise the first row of them. */
  allFavorites: boolean;
  /** null: the list could not be read. */
  recent: StartRow[] | null;
  news: StartNews[] | null;
  /** The person's active links, beside "Freigaben"; null when they could not be counted. */
  shareCount: number | null;
  /** The server's time and zone, so the server and the browser show the same days and times. */
  now: string;
  timeZone: string;
};

/** Favorites in the first row; more stand behind "Alle anzeigen". */
export const FAVORITES_ROW = 5;
