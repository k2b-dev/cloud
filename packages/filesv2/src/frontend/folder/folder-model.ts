import type { BaseSummary, BasesResult, DirectoryResult, EditorInfo, FileEntry, FileVersion, SearchResult } from "../../contracts";
import type { StartNews } from "../start/start-model";
import type { FolderListState } from "./folder-query";

/** How the folder lays out its things: rows, tiles, or levels (`layout` in the address; rows without it). */
export const FOLDER_LAYOUTS = ["list", "grid", "tree"] as const;
export type FolderLayout = (typeof FOLDER_LAYOUTS)[number];

/** A folder as the sidebar's tree shows it: its name and where it lies. */
export type TreeFolder = Pick<FileEntry, "name" | "path">;
/**
 * The folders the sidebar's tree starts with, by tree key: the open folder's way down from its storage, each level
 * holding the folder that leads on. `next` continues a level's folders; `TREE_RESTART` says that only the way down
 * stands there yet, and its folders load from their start, joined with it.
 */
export type FolderTreePages = [key: string, page: { items: TreeFolder[]; next: string | null }][];
export const TREE_RESTART = "\u2060restart";

/** What the server loads for a folder on v2 (cloud-dev/files-v2-mockup v4, images 01, 10–13, 23); plain types. */
export type FilesFolderProps = {
  bases: BaseSummary[];
  issues: BasesResult["issues"];
  /** The office editor, where an administrator configured one: "Neu" offers documents, tables and presentations. */
  editor: EditorInfo | null;
  shareCount: number | null;
  /** The storage the folder lies in, and its path in it ("" at the top). */
  base: BaseSummary;
  path: string;
  /** The first page of its things with their listing facts; null when it could not be read. */
  directory: DirectoryResult | null;
  /**
   * The folder may not be read (`denied`) or is not there (`gone`, also where the storage hides an entry the person may
   * not read): the page says so in its place, with a way on. null when it was read, or failed otherwise.
   */
  missing: "denied" | "gone" | null;
  /** A search below the folder, from the address (`q`); null without one, and when it could not be read. */
  search: { q: string; result: SearchResult | null } | null;
  /** The start of a search the address asked for that Files does not take (too long): the folder shows itself and says why. */
  refused: string | null;
  /**
   * The levels open in the tree (`open` in the address), each with its first page, so a reload shows them open again;
   * a level that could not be read stands open without its things and `TREE_RESTART`, so the browser loads its start.
   */
  open: [path: string, page: { items: FileEntry[]; next: string | null }][];
  /** What others and the person changed in the folder since the start of yesterday; null when it could not be read. */
  news: StartNews[] | null;
  /**
   * The person's own public links of the folder itself, from its parent's listing facts: how many, and how many of them
   * end and when the first does; null where the parent was not read (deeper than the tree's levels, or the storage's top).
   */
  links: { count: number; end: { at: string; count: number } | null } | null;
  /** The first people of the group a group storage belongs to and how many it holds; null for any other storage. */
  people: { people: { id: string; name: string }[]; total: number } | null;
  /** The text of the folder's README, at most its start; null without one or when it could not be read. */
  readme: { entry: FileEntry; text: string } | null;
  tree: FolderTreePages;
  /** What the address asked of the list: its kind filter, search and order (`folderQuery`). */
  state: FolderListState;
  layout: FolderLayout;
  /**
   * The file open beside its folder (image 02, `file` in the address), as the server read it: the file with its listing
   * facts where the folder's first page holds it, whether the person marked it, its versions (null when they could not
   * be read, `off` where the storage keeps none) and what happened to it lately (null when that could not be read).
   * `gone` when the file is not there or may not be read. null without an open file.
   */
  file:
    | { path: string; gone: true }
    | {
        path: string;
        gone: false;
        entry: FileEntry;
        favorite: boolean;
        versions: FileVersion[] | "off" | null;
        history: StartNews[] | null;
      }
    | null;
  /** The server's time and zone, so the server and the browser show the same days and times. */
  now: string;
  timeZone: string;
};
/** Lines of a file's history its detail shows; the whole history is a page of Activity. */
export const FILE_HISTORY_SHOWN = 5;

/**
 * Levels of a folder's way down whose folders the server reads for the sidebar's tree, one listing each; below them a
 * level holds only the folder that leads on, and its other folders load when the person asks for them.
 */
export const TREE_LEVELS = 6;
/**
 * Open levels of the tree the address holds and the server reads again on a reload, one listing each: the budget of
 * the way down. The address keeps the last ones opened; one opened before them stays open until the page is left.
 */
export const OPEN_LEVELS = TREE_LEVELS;
/** The address's order of open levels: by path, so a level always comes after the one it lies in. */
export const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/**
 * The open levels the address keeps, by path, from the levels open on the page (`opened`, full paths, oldest first):
 * only those the page shows (below the folder or below another open level), at most OPEN_LEVELS. Over the budget the
 * oldest level without an open level below it leaves first, so a parent stays while it holds a kept level and the
 * address never names a level without its parent (the server would drop it).
 */
export function keptLevels(folder: string, opened: readonly string[]): string[] {
  const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");
  // by path a level comes after the one it lies in
  const shown = new Set<string>();
  for (const path of [...opened].sort(byPath)) if (parentOf(path) === folder || shown.has(parentOf(path))) shown.add(path);
  const kept = opened.filter((path) => shown.has(path));
  while (kept.length > OPEN_LEVELS)
    kept.splice(
      kept.findIndex((path) => !kept.some((other) => parentOf(other) === path)),
      1,
    );
  return kept.sort(byPath);
}
/** Characters of a README the folder's side shows; the whole file opens beside its folder. */
export const README_SHOWN = 1_200;
