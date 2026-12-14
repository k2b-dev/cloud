import { FilegateError } from "@k2b/filegate";
import type { BaseSummary, DirectoryResult, FileEntry } from "../../contracts";
import type { requestCall } from "../../files-call";
import { filesService } from "../../service";
import { FilesError } from "../../service/errors";
import { previewRevision } from "../preview-client";
import { startOfYesterday, toNewsList } from "../start/start-page";
import {
  byPath,
  FILE_HISTORY_SHOWN,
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

type FolderService = Pick<
  typeof filesService,
  "bases" | "listMany" | "search" | "activity" | "activeShareCount" | "preview" | "storagePeople" | "entry" | "versions"
>;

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
  // whatever order the address has: by path, at most OPEN_LEVELS, each one below the folder or an open level
  const named = [
    ...new Set(
      open.flatMap((raw) => {
        const parts = raw.split("/").filter(Boolean);
        return parts.length && !parts.some((part) => part === "." || part === "..") ? [parts.join("/")] : [];
      }),
    ),
  ]
    .sort(byPath)
    .slice(0, OPEN_LEVELS);
  const full = new Set<string>();
  for (const below of named) {
    const path = [top, below].filter(Boolean).join("/");
    const parent = path.split("/").slice(0, -1).join("/");
    if (parent === top || full.has(parent)) full.add(path);
  }
  return [...full];
}

/**
 * The file open beside its folder: the file itself, its versions and what happened to it lately, each failing alone;
 * a file that is not there or may not be read is `gone`, any other failure of the file itself too (its page offers the
 * history, which knows where it went).
 */
async function readFile(
  call: ReturnType<typeof requestCall>,
  service: FolderService,
  base: BaseSummary,
  path: string,
): Promise<NonNullable<FilesFolderProps["file"]>> {
  const [read, versions, history] = await Promise.all([
    service.entry(call, { baseId: base.id, path }).catch(() => null),
    base.versioningEnabled ? service.versions(call, { baseId: base.id, path }).catch(() => null) : Promise.resolve("off" as const),
    service
      .activity(call, { baseId: base.id, path, scope: "item" })
      .then((page) => toNewsList(page.items.filter((entry) => entry.state === "done")).slice(0, FILE_HISTORY_SHOWN))
      .catch(() => null),
  ]);
  if (!read || read.entry.directory) return { path, gone: true };
  return { path, gone: false, entry: read.entry, favorite: read.favorite ?? false, versions, history };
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
    /** The file open beside the folder (`file` in the address), a path in the storage. */
    file?: string | null;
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
  const type: "all" | "directories" | "files" = options.state.filters.type ?? "all";
  // a search below a folder that does not exist or may not be read is no page of its own: the old page says so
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
  // The folder, the levels of its way down and its open levels are read together: one look at the person and their
  // storages for all of them (`listMany`), each failing alone. A search shows its hits instead of the folder's things.
  const listing = {
    sort: sort.field === "relevance" ? ("name" as const) : sort.field,
    order: sort.direction,
    type,
    groupFolders: true,
    facts: true,
  };
  const folderRead = !q && sort.field !== "relevance";
  const sidebar = levels.slice(0, TREE_LEVELS);
  const fileRead = options.file ? readFile(call, service, base, options.file) : Promise.resolve(null);
  const [lists, search, news, shareCount, people, file] = await Promise.all([
    service.listMany(call, [
      ...(folderRead ? [{ baseId: base.id, path: options.path, ...listing }] : []),
      // the parent's listing facts say how many links share the folder itself (the side column's access)
      ...sidebar.map((level, index) => ({
        baseId: base.id,
        path: level,
        type: "directories" as const,
        facts: index === levels.length - 1,
      })),
      ...open.map((path) => ({ baseId: base.id, path, ...listing })),
    ]),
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
    // the faces of a group storage beside its folder fail alone
    service.storagePeople(call, base.id).catch(() => null),
    fileRead,
  ]);
  const read = (result: PromiseSettledResult<DirectoryResult> | undefined) => (result?.status === "fulfilled" ? result.value : null);
  const own = folderRead ? lists[0] : undefined;
  // a folder that may not be read or is not there says so in its place; a storage the person cannot use at all (its
  // area is off, a home is missing) is no page of its own, the old page says why; any other failure the browser tries
  // again
  const reason = own?.status === "rejected" ? own.reason : null;
  const known = reason instanceof FilesError || reason instanceof FilegateError ? reason : null;
  const missing = known?.status === 404 ? "gone" : known?.status === 403 && known.code === "forbidden" ? "denied" : null;
  if (known?.status === 403 && !missing) throw known;
  const directory = read(own);
  const listed = sidebar.map((_, index) => {
    const page = read(lists[(folderRead ? 1 : 0) + index]);
    return page && { items: page.items.filter((entry) => entry.directory), next: page.next };
  });
  const parent = levels.length > 0 && levels.length - 1 < sidebar.length ? listed[levels.length - 1] : null;
  const facts = parent?.items.find((entry) => entry.path === options.path)?.facts;
  const links = facts ? { count: facts.links, end: facts.linksEnd ?? null } : null;
  // a level that cannot be read now stays open without its things: the browser loads its start (`TREE_RESTART`), and
  // a failure shows there with a retry, never as a level that silently closed
  const opened = open.map((path, index): FilesFolderProps["open"][number] => {
    const page = read(lists[(folderRead ? 1 : 0) + sidebar.length + index]);
    return [path, page ? { items: page.items, next: page.next } : { items: [], next: TREE_RESTART }];
  });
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
    editor: bases.editor,
    shareCount,
    base,
    path: options.path,
    directory,
    missing,
    search,
    refused: options.refused ?? null,
    open: opened,
    news,
    links,
    people,
    readme,
    tree,
    // the open file takes the listing facts of its row where the folder's first page holds it
    file:
      file && !file.gone
        ? { ...file, entry: { ...file.entry, facts: directory?.items.find((item) => item.path === file.path)?.facts ?? file.entry.facts } }
        : file,
    state: options.state,
    layout,
    now: options.now,
    timeZone: options.timeZone,
  };
}
