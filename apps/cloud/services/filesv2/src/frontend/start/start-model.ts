import type { BaseSummary, BasesResult, FileEntry, MarkedEntry, QuickPlace } from "../../contracts";

// What the server loads for "Zuletzt" and the island draws; plain types, so the loader needs no browser code.

/** A thing this person opened or changed lately, and what they did with it last: `opened` or the change's deed. */
export type StartRow = { base: MarkedEntry["base"]; entry: FileEntry; what: string; time: string };

export type FilesStartProps = {
  bases: BaseSummary[];
  /** Storage areas that could not be read: they say so above the lists, so a storage never vanishes silently. */
  issues: BasesResult["issues"];
  /** null: they could not be read, together with `recent`. */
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
  /** The person's own changes could not be read: `recent` then holds only what they opened. */
  changesFailed: boolean;
  /** The person's active links, beside "Freigaben"; null when they could not be counted. */
  shareCount: number | null;
  /** The marked folders, for the sidebar's quick access. */
  quick: QuickPlace[];
  /** The server's time and zone, so the server and the browser show the same days and times. */
  now: string;
  timeZone: string;
};

/** Favorites in the first row; more stand behind "Alle anzeigen". */
export const FAVORITES_ROW = 5;
