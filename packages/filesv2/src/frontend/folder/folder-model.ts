import type { BaseSummary, BasesResult, DirectoryResult, FileEntry, SearchResult } from "../../contracts";
import type { StartNews } from "../start/start-model";

/** How the folder lays out its things: rows, tiles, or levels. */
export const FOLDER_VIEWS = ["list", "grid", "tree"] as const;
export type FolderView = (typeof FOLDER_VIEWS)[number];
export const FOLDER_SORTS = ["name", "modified", "size"] as const;
export type FolderSort = (typeof FOLDER_SORTS)[number];

/** The folders the sidebar's tree starts with, by tree key: the open folder's way down from its storage. */
export type FolderTreePages = [key: string, page: { items: FileEntry[]; next: string | null }][];

/** What the server loads for a folder on v2 (cloud-dev/files-v2-mockup v4, images 01, 10–13, 23); plain types. */
export type FilesFolderProps = {
  bases: BaseSummary[];
  issues: BasesResult["issues"];
  shareCount: number | null;
  /** The storage the folder lies in, and its path in it ("" at the top). */
  base: BaseSummary;
  path: string;
  /** The first page of its things with their listing facts; null when it could not be read. */
  directory: DirectoryResult | null;
  /** A search below the folder, from the address (`q`); null without one, and when it could not be read. */
  search: { q: string; result: SearchResult | null } | null;
  /** What others and the person changed in the folder since the start of yesterday; null when it could not be read. */
  news: StartNews[] | null;
  /** The text of the folder's README, at most its start; null without one or when it could not be read. */
  readme: { entry: FileEntry; text: string } | null;
  tree: FolderTreePages;
  view: FolderView;
  sort: FolderSort;
  order: "asc" | "desc";
  /** The server's time and zone, so the server and the browser show the same days and times. */
  now: string;
  timeZone: string;
};

/** Levels of a folder's way down the server reads for the sidebar's tree; a deeper folder opens its last ones there. */
export const TREE_LEVELS = 6;
/** Characters of a README the folder's side shows; the whole file opens beside its folder. */
export const README_SHOWN = 1_200;
