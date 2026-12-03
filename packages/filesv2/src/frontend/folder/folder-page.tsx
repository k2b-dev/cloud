import { FilegateError } from "@k2b/filegate";
import type { BaseSummary, DirectoryResult, FileEntry } from "../../contracts";
import type { requestCall } from "../../files-call";
import { filesService } from "../../service";
import { FilesError } from "../../service/errors";
import { previewRevision } from "../preview-client";
import { startOfYesterday, toNewsList } from "../start/start-page";
import {
  type FilesFolderProps,
  FOLDER_LAYOUTS,
  type FolderLayout,
  type FolderTreePages,
  OPEN_LEVELS,
  README_SHOWN,
  TREE_LEVELS,
  TREE_RESTART,
} from "./folder-model";
import type { FolderListState } from "./folder-query";

type FolderService = Pick<typeof filesService, "bases" | "list" | "search" | "activity" | "activeShareCount" | "preview">;

const treeKey = (baseId: string, path: string) => `${baseId}\u0000${path}`;

/** The start of a README as text, from the preview service; null while it is drawn, or when it cannot be read. */
async function readmeText(call: ReturnType<typeof requestCall>, service: FolderService, base: BaseSummary, entry: FileEntry) {
  const signal = AbortSignal.timeout(5_000);
  const read = await service.preview(call, { baseId: base.id, path: entry.path, rev: previewRevision(entry), size: "text" }, signal);
  if (read.result.state !== "ready") return null;
  const text = await new Response(read.result.body).text();
  return text.length > README_SHOWN ? `${text.slice(0, README_SHOWN).trimEnd()} …` : text;
}

/**
 * A folder as the v2 page shows it (cloud-dev/files-v2-mockup v4, image 01): the first page of its things with their
 * listing facts, its README's start, what changed in it since yesterday, the way down to it for the sidebar's tree,
 * and a search below it when the address asks for one (image 10). null when the address names no storage the person
 * reaches (the old page then says why). The folder is the one read that must succeed; every other part fails alone.
 */
/**
 * The levels the address names open below the folder (as paths below it), each below the folder itself or below
 * another open level, at most OPEN_LEVELS of them, as full paths in the storage.
 */
export function openLevels(folder: string, open: readonly string[]): string[] {
  const top = folder.split("/").filter(Boolean).join("/");
  const full = new Set<string>();
  for (const raw of open) {
    const parts = raw.split("/").filter(Boolean);
    if (!parts.length || parts.some((part) => part === "." || part === "..")) continue;
    const path = [top, ...parts].filter(Boolean).join("/");
    const parent = path.split("/").slice(0, -1).join("/");
    if (parent === top || full.has(parent)) full.add(path);
    if (full.size >= OPEN_LEVELS) break;
  }
  return [...full];
}

export async function loadFolder(
  call: ReturnType<typeof requestCall>,
  options: {
    baseId: string;
    path: string;
    state: FolderListState;
    layout?: string;
    /** A search the address asked for that Files does not take (`readFolderAddress`). */
    refused?: string | null;
    /** The levels open in the tree, below the folder (`open` in the address). */
    open?: readonly string[];
    now: string;
    timeZone: string;
  },
  service: FolderService = filesService,
): Promise<FilesFolderProps | null> {
  const bases = await service.bases(call);
  const base = bases.items.find((item) => item.id === options.baseId && item.status === "existing");
  if (!base) return null;
  const layout: FolderLayout = FOLDER_LAYOUTS.find((item) => item === options.layout) ?? "list";
  const q = options.state.search?.trim() ?? "";
  const sort = options.state.sort;
  const type = options.state.filters.type ?? "all";
  // a folder or a search below it that does not exist or may not be read is no page of its own: the old page says so
  const refuse = (error: unknown) => {
    if ((error instanceof FilesError || error instanceof FilegateError) && [403, 404].includes(error.status)) throw error;
    return null;
  };
  const since = startOfYesterday(new Date(options.now), options.timeZone).toISOString();
  // the folder's way down from its storage, for the tree: its storage and each folder above it, every level with the
  // folder that leads on; the folders beside it are read for the first TREE_LEVELS levels, one page each
  const parts = options.path.split("/").filter(Boolean);
  const levels = parts.map((_, index) => parts.slice(0, index).join("/"));
  const open = layout === "tree" && !q ? openLevels(options.path, options.open ?? []) : [];
  const [directory, search, news, shareCount, listed, opened] = await Promise.all([
    // a search shows its hits instead of the folder's things (image 10)
    q || sort.field === "relevance"
      ? null
      : service
          .list(call, {
            baseId: base.id,
            path: options.path,
            sort: sort.field,
            order: sort.direction,
            type,
            groupFolders: true,
            facts: true,
          })
          .catch((error: unknown): DirectoryResult | null => refuse(error)),
    q
      ? service
          .search(call, {
            baseId: base.id,
            path: options.path,
            q,
            scope: "tree",
            sort: sort.field,
            order: sort.direction,
            type,
            groupFolders: true,
            facts: true,
          })
          .then((result) => ({ q, result }))
          .catch((error: unknown) => ({ q, result: refuse(error) }))
      : Promise.resolve(null),
    service
      .activity(call, { baseId: base.id, path: options.path, scope: "folder", from: since })
      .then((page) => toNewsList(page.items.filter((entry) => entry.state === "done")).slice(0, 8))
      .catch(() => null),
    service.activeShareCount(call).catch(() => null),
    Promise.all(
      levels.slice(0, TREE_LEVELS).map((level) =>
        service
          .list(call, { baseId: base.id, path: level, type: "directories" })
          .then((page) => ({ items: page.items.filter((entry) => entry.directory), next: page.next }))
          .catch(() => null),
      ),
    ),
    // a level that cannot be read now stays shut; it loads when the person opens it
    Promise.all(
      open.map((path) =>
        service
          .list(call, {
            baseId: base.id,
            path,
            sort: sort.field === "relevance" ? "name" : sort.field,
            order: sort.direction,
            type,
            groupFolders: true,
            facts: true,
          })
          .then((page): FilesFolderProps["open"][number] => [path, { items: page.items, next: page.next }])
          .catch(() => null),
      ),
    ),
  ]);
  // a level whose folders were not read, or lie deeper, holds the way down alone until the person opens its others
  const tree = levels.map((level, index): FolderTreePages[number] => {
    const leads = { name: parts[index]!, path: parts.slice(0, index + 1).join("/") };
    const read = listed[index];
    if (!read) return [treeKey(base.id, level), { items: [leads], next: TREE_RESTART }];
    const items = read.items.map(({ name, path }) => ({ name, path }));
    return [
      treeKey(base.id, level),
      { items: items.some((item) => item.path === leads.path) ? items : [...items, leads], next: read.next },
    ];
  });
  const readme =
    directory?.readme && !q
      ? await readmeText(call, service, base, directory.readme)
          .then((text) => (text === null ? null : { entry: directory.readme!, text }))
          .catch(() => null)
      : null;
  return {
    bases: bases.items,
    issues: bases.issues,
    shareCount,
    base,
    path: options.path,
    directory,
    search,
    refused: options.refused ?? null,
    open: opened.flatMap((level) => (level ? [level] : [])),
    news,
    readme,
    tree,
    state: options.state,
    layout,
    now: options.now,
    timeZone: options.timeZone,
  };
}
