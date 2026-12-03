import { FilegateError } from "@k2b/filegate";
import type { BaseSummary, DirectoryResult, FileEntry } from "../../contracts";
import type { requestCall } from "../../files-call";
import { filesService } from "../../service";
import { FilesError } from "../../service/errors";
import { previewRevision } from "../preview-client";
import { startOfYesterday, toNewsList } from "../start/start-page";
import {
  type FilesFolderProps,
  FOLDER_SORTS,
  FOLDER_VIEWS,
  type FolderSort,
  type FolderTreePages,
  type FolderView,
  README_SHOWN,
  TREE_LEVELS,
} from "./folder-model";

type FolderService = Pick<typeof filesService, "bases" | "list" | "search" | "activity" | "activeShareCount" | "preview">;

const treeKey = (baseId: string, path: string) => `${baseId}\u0000${path}`;
const pick = <T extends string>(value: string | undefined, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback;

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
export async function loadFolder(
  call: ReturnType<typeof requestCall>,
  options: {
    baseId: string;
    path: string;
    q: string;
    view?: string;
    sort?: string;
    order?: string;
    self: string | null;
    now: string;
    timeZone: string;
  },
  service: FolderService = filesService,
): Promise<FilesFolderProps | null> {
  const bases = await service.bases(call);
  const base = bases.items.find((item) => item.id === options.baseId && item.status === "existing");
  if (!base) return null;
  const view: FolderView = pick(options.view, FOLDER_VIEWS, "list");
  const sort: FolderSort = pick(options.sort, FOLDER_SORTS, "name");
  const order = options.order === "desc" ? "desc" : "asc";
  const since = startOfYesterday(new Date(options.now), options.timeZone).toISOString();
  // the folder's way down from its storage, for the tree: its storage and each folder above it (at most TREE_LEVELS)
  const parts = options.path.split("/").filter(Boolean);
  const levels = parts.slice(0, TREE_LEVELS).map((_, index) => parts.slice(0, index).join("/"));
  const [directory, search, news, shareCount, tree] = await Promise.all([
    service
      .list(call, { baseId: base.id, path: options.path, sort, order, groupFolders: true, facts: true })
      .catch((error: unknown): DirectoryResult | null => {
        // a folder that does not exist or may not be read is no page of its own: the old page says so
        if ((error instanceof FilesError || error instanceof FilegateError) && [403, 404].includes(error.status)) throw error;
        return null;
      }),
    options.q
      ? service
          .search(call, { baseId: base.id, path: options.path, q: options.q, scope: "tree", facts: true })
          .then((result) => ({ q: options.q, result }))
          .catch(() => ({ q: options.q, result: null }))
      : Promise.resolve(null),
    service
      .activity(call, { baseId: base.id, path: options.path, scope: "folder", from: since })
      .then((page) => toNewsList(page.items.filter((entry) => entry.state === "done")).slice(0, 8))
      .catch(() => null),
    service.activeShareCount(call).catch(() => null),
    Promise.all(
      levels.map((level) =>
        service
          .list(call, { baseId: base.id, path: level, type: "directories" })
          .then((page): FolderTreePages[number] => [treeKey(base.id, level), { items: page.items, next: page.next }])
          .catch(() => null),
      ),
    ),
  ]);
  const readme =
    directory?.readme && !options.q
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
    news,
    readme,
    tree: tree.flatMap((page) => (page ? [page] : [])),
    view,
    sort,
    order,
    now: options.now,
    timeZone: options.timeZone,
  };
}
