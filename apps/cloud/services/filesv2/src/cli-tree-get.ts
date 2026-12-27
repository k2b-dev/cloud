import { closeSync, constants, linkSync, lstatSync, mkdirSync, openSync, renameSync, type Stats } from "node:fs";
import { lstat, open, readdir, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type CloudCliContext, type CloudCliText, cliText } from "@k2b/cloud/cli";
import type { ApiType } from "./api";
import type { AdminLocator } from "./cli-address";
import { downloadPart } from "./cli-download";
import {
  hashLocalFile,
  inodeOf,
  interruptible,
  localDiskFailure,
  localStamp,
  PARALLEL_TRANSFERS,
  pause,
  reasonOf,
  statusOf,
  TaskPool,
  TreeStopError,
  treeProgress,
  treeRequest,
} from "./cli-tree-common";
import {
  LIST_FORMAT,
  type ListLine,
  readTreeList,
  type TreeLayout,
  TreeListError,
  TreeStore,
  treeLayout,
  unsafeSegment,
} from "./cli-tree-store";
import type { AdminBrowseResult, AdminEntry, DownloadLease } from "./contracts";

export type SavedTree = {
  source: string;
  folder: string;
  list: string;
  files: number;
  folders: number;
  bytes: number;
  /** Files that an earlier run had saved already. */
  kept: number;
  missing: { path: string; reason: string }[];
};

/** What the storage says about a file; it changes with the content. */
const stampOf = (item: AdminEntry) => item.revision ?? `${item.modified}:${item.size}`;
/** The reserved trash of a storage. A file that a person may keep under this name lies deeper. */
export const RESERVED_FOLDER = "trash";

const texts = {
  collision: (other: string): CloudCliText => ({
    en: `this computer takes the name for the same as "${other}", which is saved already`,
    de: `dieser Computer hält den Namen für denselben wie „${other}“, der schon gesichert ist`,
  }),
  refused: { en: "this computer cannot store the name", de: "dieser Computer kann den Namen nicht speichern" },
  occupied: {
    en: "something else already lies at this place in the folder and was not replaced",
    de: "an dieser Stelle im Ordner liegt schon etwas anderes und wurde nicht ersetzt",
  },
  different: {
    en: "the folder already holds a different file with this name, which was not replaced",
    de: "der Ordner enthält unter diesem Namen schon eine andere Datei, die nicht ersetzt wurde",
  },
  changed: { en: "it changed while it was saved", de: "sie wurde während der Sicherung geändert" },
  gone: {
    en: "it is no longer in the storage, but still in the folder",
    de: "es liegt nicht mehr in der Ablage, aber noch im Ordner",
  },
  stranger: { en: "it lies in the folder, but not in the storage", de: "es liegt im Ordner, aber nicht in der Ablage" },
} satisfies Record<string, CloudCliText | ((other: string) => CloudCliText)>;

const refusedByDisk = (error: unknown) =>
  error instanceof Error && "code" in error && ["ENAMETOOLONG", "EILSEQ", "EINVAL"].includes(String(error.code));
const errorCode = (error: unknown) => (error instanceof Error && "code" in error ? String(error.code) : "");
const inspect = (path: string): Stats | null => {
  try {
    return lstatSync(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
};

export async function saveTree(
  ctx: CloudCliContext,
  input: { locator: AdminLocator; path: string; source: string; output: string },
): Promise<SavedTree> {
  const t = (text: CloudCliText) => cliText(ctx, text);
  if (input.path.split("/")[0] === RESERVED_FOLDER)
    throw new Error(t({ en: "The trash of a storage is not saved.", de: "Der Papierkorb einer Ablage wird nicht gesichert." }));
  const layout = treeLayout(resolve(input.output));
  mkdirSync(layout.folder, { recursive: true, mode: 0o700 });
  for (const path of [layout.files, layout.work]) {
    const info = inspect(path);
    if (info && !info.isDirectory())
      throw new Error(t({ en: `${path} is not a folder. Use a new folder.`, de: `${path} ist kein Ordner. Verwende einen neuen Ordner.` }));
    if (!info) mkdirSync(path, { mode: 0o700 });
  }
  const store = TreeStore.open(layout.save);
  if (!store) throw new Error(t({ en: "Another command works with this folder.", de: "Ein anderer Befehl arbeitet mit diesem Ordner." }));
  let finished = false;
  try {
    await readEarlierList(store, layout, input.source).catch((error: unknown) => {
      throw error instanceof TreeListError ? new Error(t(error.text)) : error;
    });
    // Only this command writes there, and the lock above keeps every other one out.
    await rm(layout.partial, { recursive: true, force: true });
    mkdirSync(layout.partial, { mode: 0o700 });
    const kept = await interruptible(ctx, (signal) => walk(ctx, store, layout, input, signal));
    const totals = store.totals();
    await writeList(store, layout, input.source);
    const missing = store.problems();
    finished = true;
    return { source: input.source, folder: layout.folder, list: layout.list, ...totals, kept, missing };
  } finally {
    store.close();
    if (finished) {
      TreeStore.remove(layout.save);
      await rm(layout.partial, { recursive: true, force: true });
    }
  }
}

/** A finished save left its list, which goes back into the working state: until this run ends, the folder has no list. */
async function readEarlierList(store: TreeStore, layout: TreeLayout, source: string) {
  const sourceMismatch = (other: string) =>
    new TreeListError({
      en: `This folder holds the save of ${other}. Use a new folder for ${source}.`,
      de: `Dieser Ordner enthält die Sicherung von ${other}. Verwende für ${source} einen neuen Ordner.`,
    });
  const known = store.fact("source");
  if (known !== undefined && known !== source) throw sourceMismatch(known);
  if (known === undefined) store.clear();
  if (known === undefined && inspect(layout.list)) {
    const lines = readTreeList(layout.list);
    const rows: ListLine[] = [];
    // The header is checked with the last line, so nothing counts before the whole list was read.
    for (;;) {
      const next = await lines.next();
      if (next.done) {
        if (next.value.source !== source) throw sourceMismatch(next.value.source);
        break;
      }
      rows.push(next.value);
      if (rows.length === 1_000) flush();
    }
    flush();
    function flush() {
      store.transaction(() => {
        for (const line of rows) {
          if (line.type === "missing") continue;
          // The local file belongs to the name that was saved, before any other name that this computer takes for the same.
          const info = inspect(join(layout.files, ...line.path.split("/")));
          store.put(line.path, { kind: line.type, inode: info && inodeOf(info), ...("size" in line ? line : {}) });
        }
      });
      rows.length = 0;
    }
  }
  store.setFact("source", source);
  await rm(layout.list, { force: true });
}

async function walk(
  ctx: CloudCliContext,
  store: TreeStore,
  layout: TreeLayout,
  input: { locator: AdminLocator; path: string },
  signal: AbortSignal,
): Promise<number> {
  const api = ctx.createApiClient<ApiType>("/api/filesv2").admin;
  const t = (text: CloudCliText) => cliText(ctx, text);
  const prefix = input.path ? `${input.path}/` : "";
  const local = (path: string) => join(layout.files, ...path.split("/"));
  const pool = new TaskPool(PARALLEL_TRANSFERS, signal);
  const count = { files: 0, bytes: 0, kept: 0, partial: 0 };
  const missing = (path: string, reason: CloudCliText | string) => {
    const text = typeof reason === "string" ? reason : t(reason);
    store.transaction(() => {
      store.put(path, { kind: "missing", reason: text });
      store.problem(path, text);
    });
  };
  /** Every folder above an entry is a real one, so a link that lies there never leads out of the target. */
  const insideFolder = (path: string) => {
    let current = layout.files;
    for (const segment of ["", ...path.split("/").slice(0, -1)]) {
      if (segment) current = join(current, segment);
      if (!inspect(current)?.isDirectory()) return false;
    }
    return true;
  };
  const occupant = (info: Stats, path: string): CloudCliText | null => {
    const other = store.sharing(inodeOf(info), path);
    return other === null ? null : texts.collision(other);
  };
  const withContent = (reason: string) =>
    `${reason} ${t({ en: "(the folder with everything in it)", de: "(der Ordner mit allem darin)" })}`;
  const openFolder = (path: string): boolean => {
    const lost = (reason: CloudCliText | string) => {
      missing(path, withContent(typeof reason === "string" ? reason : t(reason)));
      return false;
    };
    if (unsafeSegment(path.split("/").at(-1)!)) return lost(texts.refused);
    try {
      if (!insideFolder(path)) return lost(texts.occupied);
      const target = local(path);
      const existing = inspect(target);
      if (existing) {
        const other = occupant(existing, path);
        if (other || !existing.isDirectory()) return lost(other ?? texts.occupied);
      } else mkdirSync(target, { mode: 0o700 });
      store.put(path, { kind: "folder", inode: inodeOf(lstatSync(target)) });
      return true;
    } catch (error) {
      if (localDiskFailure(error)) throw error;
      return lost(refusedByDisk(error) ? texts.refused : reasonOf(error));
    }
  };
  const load = async (item: AdminEntry, part: string) => {
    for (let attempt = 1; ; attempt++)
      try {
        return await downloadPart(ctx, part, (transferSignal) =>
          treeRequest<DownloadLease>(ctx, AbortSignal.any([signal, transferSignal]), (deadline) =>
            api.download.$post({ json: { ...input.locator, path: item.path } }, { init: { signal: deadline } }),
          ),
        );
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof TreeStopError || localDiskFailure(error) || statusOf(error) || attempt === 3) throw error;
        await rm(part, { force: true });
        await pause(attempt * 1_000, signal);
      }
  };
  /** Nothing else runs between the look at the other entries and the stored row, so one local file never counts for two names. */
  const keep = (path: string, stamp: string, file: { size: number; sha256: string; local: string; inode: string }) => {
    const other = store.sharing(file.inode, path);
    if (other !== null) return missing(path, texts.collision(other));
    store.put(path, { kind: "file", stamp, ...file });
    count.kept++;
  };
  const saveFile = async (item: AdminEntry, path: string) => {
    const target = local(path);
    const stamp = stampOf(item);
    const existing = inspect(target);
    const known = store.get(path);
    let present: { size: number; sha256: string; local: string; inode: string } | null = null;
    if (existing) {
      const other = occupant(existing, path);
      if (other || !existing.isFile() || !insideFolder(path)) return missing(path, other ?? texts.occupied);
      const current = localStamp(existing);
      if (known?.kind === "file" && known.sha256 && known.local === current)
        present = { size: known.size, sha256: known.sha256, local: current, inode: inodeOf(existing) };
      else {
        const hash = await hashLocalFile(target, signal);
        present = { size: hash.size, sha256: hash.sha256, local: current, inode: inodeOf(existing) };
      }
      // The storage has not touched the file since it was saved, and neither has anyone here.
      if (known?.kind === "file" && known.stamp === stamp && known.sha256 === present.sha256 && known.size === present.size)
        return keep(path, stamp, present);
    }
    const part = join(layout.partial, String(++count.partial));
    try {
      const loaded = await load(item, part);
      if (loaded.bytes !== item.size) return missing(path, texts.changed);
      if (present) {
        if (present.size !== loaded.bytes || present.sha256 !== loaded.sha256) return missing(path, texts.different);
        return keep(path, stamp, present);
      }
      // From here to the stored row nothing else runs in this process, so a second name for the same local file finds this one.
      if (!insideFolder(path)) return missing(path, texts.occupied);
      if (!placeFile(part, target)) {
        const winner = inspect(target);
        return missing(path, (winner && occupant(winner, path)) ?? texts.occupied);
      }
      const placed = lstatSync(target);
      store.put(path, {
        kind: "file",
        stamp,
        size: loaded.bytes,
        sha256: loaded.sha256,
        local: localStamp(placed),
        inode: inodeOf(placed),
      });
    } finally {
      await rm(part, { force: true });
    }
  };
  /** Names that some disks take for one. The first in the order of the storage is done before the second begins. */
  const alike = (path: string) => path.normalize("NFC").toLowerCase();
  const underway = new Set<string>();
  const file = async (item: AdminEntry, path: string) => {
    try {
      await saveFile(item, path);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof TreeStopError || localDiskFailure(error)) throw error;
      missing(path, refusedByDisk(error) ? texts.refused : reasonOf(error));
    }
    underway.delete(alike(path));
    count.files++;
    count.bytes += item.size;
  };
  const progress = treeProgress(ctx, () => ({
    en: `Saving: ${count.files} files, ${(count.bytes / 1024 ** 2).toFixed(1)} MiB`,
    de: `Sichern: ${count.files} Dateien, ${(count.bytes / 1024 ** 2).toFixed(1)} MiB`,
  }));
  try {
    store.queue("");
    for (let folder = store.nextFolder(); folder !== null; folder = store.nextFolder()) {
      let after: string | undefined;
      do {
        signal.throwIfAborted();
        let page: AdminBrowseResult;
        try {
          page = await treeRequest<AdminBrowseResult>(ctx, signal, (deadline) =>
            api.entries.$get(
              { query: { ...input.locator, path: `${prefix}${folder}`.replace(/\/$/, ""), after } },
              { init: { signal: deadline } },
            ),
          );
        } catch (error) {
          signal.throwIfAborted();
          // Without its first page there is nothing to save, and the reason belongs to the command itself.
          if (error instanceof TreeStopError || (folder === "" && after === undefined)) throw error;
          missing(folder, withContent(reasonOf(error)));
          break;
        }
        for (const item of page.items) {
          if (!item.path.startsWith(prefix))
            throw new Error(t({ en: "Unexpected answer from Cloud.", de: "Unerwartete Antwort von Cloud." }));
          if (item.path === RESERVED_FOLDER) continue;
          const path = item.path.slice(prefix.length);
          if (item.directory) {
            if (openFolder(path)) store.queue(path);
          } else if (unsafeSegment(item.name)) missing(path, texts.refused);
          else {
            if (underway.has(alike(path))) await pool.drain();
            underway.add(alike(path));
            await pool.add(() => file(item, path));
          }
        }
        after = page.next ?? undefined;
      } while (after !== undefined);
      store.folderDone(folder);
    }
    await pool.drain();
    await compareFolder(store, layout, signal, (path, text) => store.problem(path, t(text)));
    return count.kept;
  } finally {
    progress.done();
    await pool.settle();
  }
}

/**
 * Moves a finished download to its name without replacing anything: a link refuses an existing name. File systems
 * without links, as on many external disks, first take the name with an empty file of their own.
 */
function placeFile(part: string, target: string): boolean {
  try {
    linkSync(part, target);
    return true;
  } catch (error) {
    if (errorCode(error) === "EEXIST") return false;
    if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK"].includes(errorCode(error))) throw error;
  }
  try {
    closeSync(openSync(target, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600));
  } catch (error) {
    if (errorCode(error) === "EEXIST") return false;
    throw error;
  }
  renameSync(part, target);
  return true;
}

/** The list describes the folder only if both hold the same entries, so whatever this run did not meet is named. */
async function compareFolder(
  store: TreeStore,
  layout: TreeLayout,
  signal: AbortSignal,
  problem: (path: string, text: CloudCliText) => void,
) {
  for (const rows of store.pages(""))
    for (const row of rows) {
      if (row.run === store.run) continue;
      const left = await lstat(join(layout.files, ...row.path.split("/"))).catch(() => null);
      if (left) problem(row.path, texts.gone);
      store.remove(row.path);
    }
  const folders = [""];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    signal.throwIfAborted();
    for (const entry of await readdir(join(layout.files, ...folder.split("/")), { withFileTypes: true })) {
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      const row = store.get(path);
      if (row) {
        // A folder that could not be read to its end is missing, but what it already holds was saved.
        if (entry.isDirectory()) folders.push(path);
        continue;
      }
      // Some file systems return a name in another composition of its letters than it was written with.
      const info = await lstat(join(layout.files, ...path.split("/")));
      const same = store.sharing(inodeOf(info), path);
      if (same === null) problem(path, texts.stranger);
      else if (entry.isDirectory()) folders.push(path);
    }
  }
}

/** The list appears whole or not at all, and only at the end of a run. */
async function writeList(store: TreeStore, layout: TreeLayout, source: string) {
  const file = join(layout.work, "list.jsonl");
  await rm(file, { force: true });
  const handle = await open(file, "wx", 0o600);
  try {
    await handle.write(`${JSON.stringify({ format: LIST_FORMAT, version: 1, source, ...store.totals() })}\n`);
    for (const rows of store.pages("", 1_000))
      await handle.write(
        `${rows
          .map((row) =>
            JSON.stringify(
              row.kind === "file"
                ? { type: "file", path: row.path, size: row.size, sha256: row.sha256, stamp: row.stamp }
                : row.kind === "folder"
                  ? { type: "folder", path: row.path }
                  : { type: "missing", path: row.path, reason: row.reason ?? "" },
            ),
          )
          .join("\n")}\n`,
      );
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(file, layout.list);
}
