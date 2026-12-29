import {
  type BigIntStats,
  closeSync,
  constants,
  linkSync,
  lstatSync,
  lutimesSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { lutimes, open, readdir, rename, rm, utimes } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type CloudCliContext, type CloudCliText, cliText } from "@k2b/cloud/cli";
import type { ApiType } from "./api";
import type { AdminLocator } from "./cli-address";
import { downloadPart, TransferError } from "./cli-download";
import {
  errorCode,
  hashLocalFile,
  inodeOf,
  interruptible,
  localDiskFailure,
  localName,
  localStamp,
  PARALLEL_TRANSFERS,
  reasonOf,
  statusOf,
  TaskPool,
  TreeStopError,
  treeProgress,
  treeRequest,
} from "./cli-tree-common";
import {
  LIST_FORMAT,
  type ListedEntry,
  type ListLine,
  NEVER_LISTED,
  readTreeList,
  type TreeLayout,
  TreeListError,
  type TreeProblem,
  type TreeRow,
  TreeStore,
  treeLayout,
  unsafePath,
  unsafeSegment,
} from "./cli-tree-store";
import { pause } from "./cli-wait";
import type { AdminBrowseResult, AdminEntry, DownloadLease } from "./contracts";

export type SavedTree = {
  source: string;
  folder: string;
  list: string;
  files: number;
  folders: number;
  bytes: number;
  /** Files that were complete before this run. */
  kept: number;
  /** The storage has a trash, which is never part of a save. */
  trashLeftOut: boolean;
  /** What a listing never names, so it is neither saved nor among the problems. */
  neverListed: string[];
  /** Everything in which the folder differs from the storage, sorted by path. Empty means the save is complete. */
  problems: TreeProblem[];
};

/** What the storage says about a file; it changes with the content. */
const stampOf = (item: AdminEntry) => item.revision ?? `${item.modified}:${item.size}`;
/** The reserved trash of a storage. A folder that a person keeps under this name lies deeper. */
const isTrash = (item: AdminEntry) => item.directory && item.path === "trash";
/** How long the save waits for a store that does not answer, before it stops. */
const OUTAGE_DELAYS_MS = [1_000, 3_000, 10_000, 30_000, 60_000] as const;
const BROKEN_ATTEMPTS = 3;
/** How often the listing of one folder begins again before the folder counts as unread. */
const LISTING_PASSES = 20;
/** Entries per page, the most that Cloud gives. */
const LISTING_PAGE = "1000";
/** The path under which the list names the saved folder itself. */
const WHOLE = "/";
/** The number of no run: this one still has to meet the entry in the storage. */
const BEFORE = 0;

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
  notUtf8: {
    en: "the file server does not find it under this name, probably because the name is not UTF-8",
    de: "der Dateiserver findet den Eintrag unter diesem Namen nicht, vermutlich weil der Name nicht UTF-8 ist",
  },
  notListed: {
    en: "the file server cannot list it, for example because of a socket, a pipe or a device in it, or because of more than 100,000 entries",
    de: "der Dateiserver kann den Ordner nicht auflisten, zum Beispiel wegen eines Sockets, einer Pipe oder eines Geräts darin oder wegen mehr als 100.000 Einträgen",
  },
  several: (entries: number): CloudCliText => ({
    en: `${entries} entries of the storage arrive under this name, probably because names are not UTF-8; only an administrator of the file server can tell them apart`,
    de: `${entries} Einträge der Ablage kommen unter diesem Namen an, vermutlich weil Namen nicht UTF-8 sind; nur wer den Dateiserver verwaltet, kann sie unterscheiden`,
  }),
  different: {
    en: "the folder already holds a different file with this name, which was not replaced",
    de: "der Ordner enthält unter diesem Namen schon eine andere Datei, die nicht ersetzt wurde",
  },
  changed: { en: "it changed while it was saved", de: "der Eintrag wurde während der Sicherung geändert" },
  added: {
    en: "it was added while the storage was saved",
    de: "der Eintrag kam während der Sicherung hinzu",
  },
  gone: {
    en: "it is no longer in the storage, but still in the folder",
    de: "der Eintrag liegt nicht mehr in der Ablage, aber noch im Ordner",
  },
  stranger: {
    en: "it lies in the folder, but not in the storage",
    de: "der Eintrag liegt im Ordner, aber nicht in der Ablage",
  },
  notDelivered: (status: number | null): CloudCliText => ({
    en: `the download failed${status === null ? "" : ` (HTTP ${status})`}`,
    de: `der Download ist fehlgeschlagen${status === null ? "" : ` (HTTP ${status})`}`,
  }),
  brokenOff: {
    en: "the file server broke off the listing again and again, as it does when anybody changes files there",
    de: "der Dateiserver hat die Auflistung immer wieder abgebrochen, wie immer, wenn dort jemand Dateien ändert",
  },
  partly: { en: "(entries of this folder can be missing)", de: "(Einträge dieses Ordners können fehlen)" },
  notCompared: {
    en: "(the folder was saved, but not compared with the storage again)",
    de: "(der Ordner wurde gesichert, aber nicht noch einmal mit der Ablage verglichen)",
  },
  withContent: { en: "(the folder with everything in it)", de: "(der Ordner mit allem darin)" },
  noStore: {
    en: "The file server or the object storage does not answer.",
    de: "Der Dateiserver oder der Objektspeicher antwortet nicht.",
  },
} satisfies Record<string, CloudCliText | ((value: never) => CloudCliText)>;

const refusedByDisk = (error: unknown) => ["ENAMETOOLONG", "EILSEQ", "EINVAL"].includes(errorCode(error));
const inspect = (path: string): BigIntStats | null => {
  try {
    return lstatSync(path, { bigint: true });
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(errorCode(error))) return null;
    throw error;
  }
};
/** Where a name was not UTF-8, this character stands for each of its bytes that could not be read. */
const UNREADABLE = "\uFFFD";
/** Names that some disks take for one. The first in the order of the storage is done before the second begins. */
const alike = (path: string) => path.normalize("NFC").toUpperCase().toLowerCase();

export async function saveTree(
  ctx: CloudCliContext,
  input: { locator: AdminLocator; path: string; source: string; output: string },
): Promise<SavedTree> {
  const t = (text: CloudCliText) => cliText(ctx, text);
  if (input.path.split("/")[0] === "trash")
    throw new Error(t({ en: "The trash of a storage is not saved.", de: "Der Papierkorb einer Ablage wird nicht gesichert." }));
  const layout = treeLayout(resolve(input.output));
  mkdirSync(layout.folder, { recursive: true, mode: 0o700 });
  for (const path of [layout.files, layout.work]) {
    const info = inspect(path);
    if (info && !info.isDirectory())
      throw new Error(t({ en: `${path} is not a folder. Use a new folder.`, de: `${path} ist kein Ordner. Verwende einen neuen Ordner.` }));
    if (!info) mkdirSync(path, { mode: 0o700 });
  }
  // The command keeps its own state here, so each has to be a plain file, and nothing that it writes to may lie elsewhere too.
  for (const path of [layout.list, ...readdirSync(layout.work).map((name) => join(layout.work, name))]) {
    const info = inspect(path);
    if (!info || (path === layout.partial ? info.isDirectory() : info.isFile() && (path === layout.list || info.nlink <= 1n))) continue;
    throw new Error(
      t({
        en: `${path} is a link or not a plain file. Use a new folder.`,
        de: `${path} ist eine Verknüpfung oder keine gewöhnliche Datei. Verwende einen neuen Ordner.`,
      }),
    );
  }
  const store = TreeStore.open(layout.state);
  if (!store) throw new Error(t({ en: "Another command is using this folder.", de: "Ein anderer Befehl verwendet diesen Ordner gerade." }));
  let finished = false;
  try {
    await readEarlierList(store, layout, input.source).catch((error: unknown) => {
      throw error instanceof TreeListError ? new Error(t(error.text)) : error;
    });
    // Only this command writes there, and the lock above keeps every other one out.
    await rm(layout.partial, { recursive: true, force: true });
    mkdirSync(layout.partial, { mode: 0o700 });
    const run = await interruptible(ctx, (signal) => new TreeSave(ctx, store, layout, input, signal).run());
    const { missing: _missing, extra: _extra, ...totals } = store.totals();
    await writeList(store, layout, input.source);
    const problems = store.problems();
    finished = true;
    return { source: input.source, folder: layout.folder, list: layout.list, ...totals, ...run, neverListed: NEVER_LISTED, problems };
  } finally {
    // Without a source nothing was saved, and the folder is free for any other storage.
    const free = finished || store.source() === undefined;
    store.close();
    if (free) await rm(layout.work, { recursive: true, force: true });
  }
}

/** A finished save left its list, which goes back into the working state: until this run ends, the folder has no list. */
async function readEarlierList(store: TreeStore, layout: TreeLayout, source: string) {
  const checkSource = (other: string) => {
    if (other === source) return;
    throw new TreeListError({
      en: `This folder holds the save of ${other}. Use a new folder for ${source}.`,
      de: `Dieser Ordner enthält die Sicherung von ${other}. Verwende für ${source} einen neuen Ordner.`,
    });
  };
  const known = store.source();
  if (known === undefined) store.clear();
  else checkSource(known);
  // Also with a known source: a file of somebody else under this name is refused, never removed.
  if (inspect(layout.list)) {
    const lines = readTreeList(layout.list);
    const rows: ListLine[] = [];
    const flush = () => {
      store.transaction(() => {
        for (const line of rows) {
          if (line.type === "missing" || store.get(line.path)) continue;
          // Why it lies in the folder stays true until the storage has it again. The name of a problem was not checked yet.
          if (line.type === "extra") {
            if (!unsafePath(line.path)) store.put(line.path, { kind: "extra", reason: line.reason }, BEFORE);
            continue;
          }
          // The local file belongs to the name that was saved, before any other name that this computer takes for the same.
          const info = inspect(join(layout.files, ...line.path.split("/")));
          store.put(line.path, { ...line, kind: line.type, inode: info && inodeOf(info) }, BEFORE);
        }
      });
      rows.length = 0;
    };
    // The end of the list proves that it is whole, so nothing counts before `setSource` below.
    for (;;) {
      const next = await lines.next();
      if (next.done) {
        checkSource(next.value.source);
        break;
      }
      rows.push(next.value);
      if (rows.length === 1_000) flush();
    }
    flush();
    store.setSource(source);
    await rm(layout.list, { force: true });
  }
}

type LocalFile = { size: number; sha256: string; local: string; inode: string };

class TreeSave {
  readonly #api;
  readonly #prefix: string;
  readonly #stop = new AbortController();
  readonly #signal: AbortSignal;
  readonly #pool: TaskPool;
  readonly #count = { files: 0, bytes: 0, kept: 0, partial: 0 };
  /** Files that are on their way, by the name that the most forgiving disk gives them. */
  readonly #underway = new Set<string>();
  #trashLeftOut = false;
  /** The listing of the saved folder itself broke off, so nothing is known about what it did not name. */
  #topUnread = false;

  constructor(
    private readonly ctx: CloudCliContext,
    private readonly store: TreeStore,
    private readonly layout: TreeLayout,
    private readonly input: { locator: AdminLocator; path: string; source: string },
    interrupted: AbortSignal,
  ) {
    this.#api = ctx.createApiClient<ApiType>("/api/filesv2").admin;
    this.#prefix = input.path ? `${input.path}/` : "";
    this.#signal = AbortSignal.any([interrupted, this.#stop.signal]);
    this.#pool = new TaskPool(PARALLEL_TRANSFERS, this.#signal, (error) => this.#stop.abort(error));
  }

  async run(): Promise<Pick<SavedTree, "kept" | "trashLeftOut">> {
    const progress = treeProgress(this.ctx, () => ({
      en: `Saving: ${this.#count.files} files, ${(this.#count.bytes / 1024 ** 2).toFixed(1)} MiB`,
      de: `Sicherung: ${this.#count.files} Dateien, ${(this.#count.bytes / 1024 ** 2).toFixed(1)} MiB`,
    }));
    try {
      await this.#load();
      await this.#lookAgain();
      this.#nameGone();
      await this.#compareFolder();
      await this.#dateFolders();
      return { kept: this.#count.kept, trashLeftOut: this.#trashLeftOut };
    } finally {
      progress.done();
      await this.#pool.settle();
    }
  }

  #text(text: CloudCliText) {
    return cliText(this.ctx, text);
  }
  #local(path: string) {
    return join(this.layout.files, ...path.split("/"));
  }

  /**
   * One folder of the storage, page by page. The trash is left out. The file server ends a listing as soon as anybody
   * writes there, in any storage, and after one minute. The next pass then begins at the first page again, so a caller
   * meets entries more than once, and must not let the server wait between two pages.
   */
  async *#pages(folder: string): AsyncGenerator<{ entries: ListedEntry[]; pass: number }> {
    for (let pass = 1; ; pass++) {
      let after: string | undefined;
      try {
        do {
          const page = await treeRequest<AdminBrowseResult>(this.ctx, this.#signal, (signal) =>
            this.#api.entries.$get(
              { query: { ...this.input.locator, path: `${this.#prefix}${folder}`.replace(/\/$/, ""), after, limit: LISTING_PAGE } },
              { init: { signal } },
            ),
          );
          const entries: ListedEntry[] = [];
          for (const item of page.items) {
            const path = folder ? `${folder}/${item.name}` : item.name;
            if (item.path !== `${this.#prefix}${path}`)
              throw new TreeStopError(
                this.#text({ en: "Cloud sent an unexpected answer.", de: "Cloud hat eine unerwartete Antwort gesendet." }),
              );
            if (isTrash(item)) this.#trashLeftOut = true;
            else entries.push({ item, path });
          }
          yield { entries, pass };
          after = page.next ?? undefined;
        } while (after !== undefined);
        return;
      } catch (error) {
        // Without a mark of an earlier page the refusal means the folder itself.
        if (after === undefined || statusOf(error) !== 409) throw error;
        if (pass === LISTING_PASSES) throw new Error(this.#text(texts.brokenOff));
        await pause(Math.min(pass * 50, 500), this.#signal);
      }
    }
  }

  /** A refusal can concern one entry or everything, for example after the role ended. Only one entry is named and passed. */
  async #concernsOnlyOne(error: unknown) {
    this.#signal.throwIfAborted();
    if (error instanceof TreeStopError || localDiskFailure(error)) throw error;
    const status = statusOf(error);
    if (status !== 403 && status < 500) return;
    try {
      await treeRequest<AdminBrowseResult>(this.ctx, this.#signal, (signal) =>
        this.#api.entries.$get({ query: { ...this.input.locator, path: this.input.path } }, { init: { signal } }),
      );
    } catch (failure) {
      this.#signal.throwIfAborted();
      throw failure instanceof TreeStopError ? failure : new TreeStopError(reasonOf(failure));
    }
  }

  #missing(path: string, reason: CloudCliText | string, more: { entries?: number; unread?: 1 } = {}) {
    const text = typeof reason === "string" ? reason : this.#text(reason);
    this.store.put(path, { kind: "missing", reason: text, ...more });
  }
  #missingFolder(path: string, reason: CloudCliText | string, extent: CloudCliText = texts.withContent, more: { unread?: 1 } = {}) {
    this.#missing(path || WHOLE, `${typeof reason === "string" ? reason : this.#text(reason)} ${this.#text(extent)}`, more);
  }
  /** Nobody can say which of them a download would bring, so not one of them is saved. */
  #several(path: string, entries: number) {
    this.#missing(path, texts.several(entries), { entries, unread: 1 });
  }
  /** The file server lists an entry whose name is not UTF-8, but it knows nothing under the name that it sent. */
  #reasonFor(path: string, error: unknown): CloudCliText | string {
    return statusOf(error) === 404 && path.slice(path.lastIndexOf("/") + 1).includes(UNREADABLE) ? texts.notUtf8 : reasonOf(error);
  }
  /** The rest of the storage answers, so an error of the server means this folder and not an outage. */
  #folderReason(folder: string, error: unknown): CloudCliText | string {
    return statusOf(error) >= 500 ? texts.notListed : this.#reasonFor(folder, error);
  }

  /** Every folder above an entry is a real one, so a link that lies there never leads out of the target. */
  #inside(path: string): boolean {
    let current = this.layout.files;
    for (const segment of ["", ...path.split("/").slice(0, -1)]) {
      if (segment) current = join(current, segment);
      if (!inspect(current)?.isDirectory()) return false;
    }
    return true;
  }
  /** Another saved entry that is this very local file or folder. */
  #occupant(info: BigIntStats, path: string): CloudCliText | null {
    const inode = inodeOf(info);
    for (const other of this.store.withInode(inode, path)) {
      // The number may belong to a new file by now, so the other entry has to lead here today.
      const now = inspect(this.#local(other));
      if (now && inodeOf(now) === inode) return texts.collision(other);
    }
    return null;
  }

  async #load() {
    this.store.queue("");
    for (let folder = this.store.nextFolder(); folder !== null; folder = this.store.nextFolder()) {
      const broken = await this.#list(folder);
      if (broken) {
        // Without its first page there is nothing to save, and the reason belongs to the command itself.
        if (folder === "" && !broken.begun) throw broken.error;
        await this.#concernsOnlyOne(broken.error);
        if (folder === "") this.#topUnread = true;
        const extent = broken.begun ? texts.partly : texts.withContent;
        this.#missingFolder(folder, this.#folderReason(folder, broken.error), extent, { unread: 1 });
      }
      // Only now Cloud has confirmed the storage and the folder in it, and nothing was saved before.
      if (folder === "") this.store.setSource(this.input.source);
      for (const { item, path, entries } of this.store.listing()) {
        if (entries > 1) {
          this.#several(path, entries);
          continue;
        }
        if (item.directory) {
          if (this.#openFolder(path, item.modified)) this.store.queue(path);
          continue;
        }
        const key = alike(path);
        if (this.#underway.has(key)) await this.#pool.drain();
        this.#underway.add(key);
        await this.#pool.add(async () => {
          await this.#file(item, path);
          this.#underway.delete(key);
        });
      }
      this.store.folderDone(folder);
    }
    await this.#pool.drain();
  }
  /**
   * The whole listing of a folder goes to the disk before its first download, which could take longer than a listing lives.
   * Returns why it did not come to its end; what was read until then stays.
   */
  async #list(folder: string): Promise<{ error: unknown; begun: boolean } | null> {
    this.store.clearListing();
    let last = 0;
    try {
      for await (const { entries, pass } of this.#pages(folder)) {
        this.store.addListing(entries, pass);
        last = pass;
      }
      this.store.finishListing(last);
      return null;
    } catch (error) {
      this.store.breakListing();
      return { error, begun: last > 0 };
    }
  }

  #openFolder(path: string, modified: string): boolean {
    const lost = (reason: CloudCliText | string) => {
      this.#missingFolder(path, reason);
      return false;
    };
    if (unsafeSegment(path.split("/").at(-1)!)) return lost(texts.refused);
    try {
      if (!this.#inside(path)) return lost(texts.occupied);
      const target = this.#local(path);
      const existing = inspect(target);
      if (existing) {
        const other = this.#occupant(existing, path);
        if (other || !existing.isDirectory()) return lost(other ?? texts.occupied);
      } else mkdirSync(target, { mode: 0o700 });
      this.store.put(path, { kind: "folder", modified, inode: inodeOf(existing ?? lstatSync(target, { bigint: true })) });
      return true;
    } catch (error) {
      if (localDiskFailure(error)) throw error;
      return lost(refusedByDisk(error) ? texts.refused : reasonOf(error));
    }
  }

  async #file(item: AdminEntry, path: string) {
    try {
      if (unsafeSegment(item.name)) this.#missing(path, texts.refused);
      else await this.#saveFile(item, path);
    } catch (error) {
      await this.#concernsOnlyOne(error);
      const reason = error instanceof TransferError ? texts.notDelivered(error.status) : this.#reasonFor(path, error);
      this.#missing(path, refusedByDisk(error) ? texts.refused : reason);
    }
    this.#count.files++;
    this.#count.bytes += item.size;
  }

  async #saveFile(item: AdminEntry, path: string) {
    const target = this.#local(path);
    const stamp = stampOf(item);
    const existing = inspect(target);
    let present: LocalFile | null = null;
    if (existing) {
      const other = this.#occupant(existing, path);
      if (other || !existing.isFile() || !this.#inside(path)) return this.#missing(path, other ?? texts.occupied);
      const known = this.store.get(path);
      const local = localStamp(existing);
      const content =
        known?.sha256 && known.local === local ? { size: known.size, sha256: known.sha256 } : await hashLocalFile(target, this.#signal);
      present = { ...content, local, inode: inodeOf(existing) };
      // The storage has not touched the file since it was saved, and neither has anyone here.
      if (known?.stamp === stamp && known.sha256 === present.sha256 && known.size === present.size) return this.#keep(path, item, present);
    }
    const part = join(this.layout.partial, String(++this.#count.partial));
    try {
      const loaded = await this.#download(item, part);
      if (loaded.bytes !== item.size) return this.#missing(path, texts.changed);
      if (present) {
        if (present.size !== loaded.bytes || present.sha256 !== loaded.sha256) return this.#missing(path, texts.different);
        return this.#keep(path, item, present);
      }
      // The list holds the date too, for a disk that does not take it.
      const modified = new Date(item.modified);
      await utimes(part, modified, modified).catch(() => undefined);
      // From here to the stored row nothing else runs in this process, so a second name for the same local file finds this one.
      if (!this.#inside(path)) return this.#missing(path, texts.occupied);
      if (!placeFile(part, target)) {
        const winner = inspect(target);
        return this.#missing(path, (winner && this.#occupant(winner, path)) ?? texts.occupied);
      }
      const placed = lstatSync(target, { bigint: true });
      this.store.put(path, {
        kind: "file",
        stamp,
        modified: item.modified,
        size: loaded.bytes,
        sha256: loaded.sha256,
        local: localStamp(placed),
        inode: inodeOf(placed),
        written: 1,
      });
    } finally {
      await rm(part, { force: true });
    }
  }
  /** Nothing else runs between the look at the other entries and the stored row, so one local file never counts for two names. */
  #keep(path: string, item: AdminEntry, file: LocalFile) {
    const info = inspect(this.#local(path));
    if (!info || localStamp(info) !== file.local) return this.#missing(path, texts.occupied);
    const other = this.#occupant(info, path);
    if (other) return this.#missing(path, other);
    this.store.put(path, { kind: "file", stamp: stampOf(item), modified: item.modified, ...file, local: this.#date(path, item, info) });
    this.#count.kept++;
  }

  /** The content is the same, but the storage can have a new date for it. */
  #date(path: string, item: AdminEntry, info: BigIntStats): string {
    const date = new Date(item.modified);
    if (BigInt(date.getTime()) === info.mtimeNs / 1_000_000n) return localStamp(info);
    try {
      lutimesSync(this.#local(path), date, date);
    } catch {
      // The list holds the date too, for a disk that does not take it.
    }
    return localStamp(lstatSync(this.#local(path), { bigint: true }));
  }

  async #download(item: AdminEntry, part: string) {
    for (let broken = 0, outages = 0; ; ) {
      try {
        return await downloadPart(
          this.ctx,
          part,
          (transfer) =>
            treeRequest<DownloadLease>(this.ctx, AbortSignal.any([this.#signal, transfer]), (signal) =>
              this.#api.download.$post({ json: { ...this.input.locator, path: item.path } }, { init: { signal } }),
            ),
          { signal: this.#signal, patient: true },
        );
      } catch (error) {
        this.#signal.throwIfAborted();
        if (!(error instanceof TransferError) || error.kind === "refused") throw error;
        await rm(part, { force: true });
        if (error.kind === "outage") {
          // A store that does not answer says nothing about this file, so it never counts as missing.
          const delay = OUTAGE_DELAYS_MS[outages++];
          if (delay === undefined) throw new TreeStopError(this.#text(texts.noStore));
          await pause(delay, this.#signal);
        } else if (++broken < BROKEN_ATTEMPTS) await pause(broken * 1_000, this.#signal);
        else throw error;
      }
    }
  }

  /**
   * The end of every save: reads the folders once more and compares what the storage holds now with what this run saved.
   * Only in the storage, only in the save, or different: each is named. A file that this run wrote and that is different
   * now goes again, so that the next run loads it anew.
   */
  async #lookAgain() {
    for (const folder of this.#savedFolders()) {
      // Its parent can have named it meanwhile.
      if (folder !== "" && this.store.get(folder)?.kind !== "folder") continue;
      const broken = await this.#list(folder);
      if (broken && folder !== "" && statusOf(broken.error) === 404) {
        this.#gone(folder);
        continue;
      }
      if (broken) await this.#concernsOnlyOne(broken.error);
      for (const { item, path, entries } of this.store.listing()) {
        const known = this.store.get(path);
        const row = known?.run === this.store.run ? known : null;
        if (entries > 1) {
          if (row) await this.#takeBack(row);
          this.#several(path, Math.max(entries, row?.entries ?? 0));
        } else if (!row) {
          if (item.directory) this.#missingFolder(path, texts.added);
          else this.#missing(path, texts.added);
        } else if (row.kind === "missing") continue;
        // Everything that comes or goes in a folder gives it a new date, so the last one counts.
        else if (row.kind === "folder" && item.directory) this.store.date(path, item.modified);
        else if (row.kind === "folder" || item.directory || row.stamp !== stampOf(item) || row.modified !== item.modified) {
          await this.#takeBack(row);
          this.#missing(path, texts.changed);
        }
      }
      if (broken) this.#missingFolder(folder, this.#folderReason(folder, broken.error), texts.notCompared, { unread: 1 });
      else this.store.looked();
    }
  }
  /** What the second look did not meet again was deleted or moved after it was saved. The local file stays: it can be the last one. */
  #nameGone() {
    for (const rows of this.store.pages())
      for (const { path, kind, run, looked } of rows) {
        if (run !== this.store.run || looked || (kind !== "file" && kind !== "folder")) continue;
        if (!this.store.get(path.slice(0, Math.max(path.lastIndexOf("/"), 0)) || WHOLE)?.unread) this.#gone(path);
      }
  }
  #gone(path: string) {
    this.store.put(path, { kind: "extra", reason: this.#text(texts.gone) });
  }
  /** Without the folders that the first look did not read to the end: there nobody can say what was added later. */
  *#savedFolders(): Generator<string> {
    if (!this.#topUnread) yield "";
    for (const rows of this.store.pages()) for (const row of rows) if (row.kind === "folder" && row.run === this.store.run) yield row.path;
  }
  async #takeBack(row: TreeRow) {
    if (!row.written || !this.#inside(row.path)) return;
    const target = this.#local(row.path);
    const info = inspect(target);
    if (info && localStamp(info) === row.local) await rm(target);
  }

  /** The list describes the folder only if both hold the same entries, so whatever this run did not meet is named. */
  async #compareFolder() {
    for (const rows of this.store.pages())
      for (const row of rows) {
        if (row.run === this.store.run) continue;
        // What an earlier run could not save says nothing about this one.
        // A name that is not UTF-8 leads nowhere as text, and the look into the folder below finds it again.
        const usable = row.kind !== "missing" && row.path.isWellFormed();
        const left = usable && this.#inside(row.path) ? inspect(this.#local(row.path)) : null;
        if (left && row.kind === "extra") {
          this.store.put(row.path, row);
          continue;
        }
        // The storage could not be asked about it: what an earlier run saved stays in the list as long as it is unchanged.
        if (left && this.#belowMissingFolder(row.path) && (await this.#unchanged(row, left))) this.store.put(row.path, row);
        else if (left) this.#gone(row.path);
        else this.store.remove(row.path);
      }
    this.store.queue("");
    for (let folder = this.store.nextFolder(); folder !== null; folder = this.store.nextFolder()) {
      this.#signal.throwIfAborted();
      const directory = folder ? this.#local(folder) : this.layout.files;
      for (const bytes of await readdir(directory, { encoding: "buffer" })) {
        const name = localName(bytes);
        const path = folder ? `${folder}/${name}` : name;
        if (!name.isWellFormed()) {
          // Not UTF-8, and nothing that was saved here has such a name.
          this.store.put(path, { kind: "extra", reason: this.#text(texts.stranger) });
          continue;
        }
        const info = inspect(this.#local(path));
        // Some file systems return a name in another composition of its letters than it was written with.
        if (info && !this.store.get(path) && !this.#occupant(info, path))
          this.store.put(path, { kind: "extra", reason: this.#text(texts.stranger) });
        else if (info?.isDirectory()) this.store.queue(path);
      }
      this.store.folderDone(folder);
    }
  }
  /** Last, because every file that comes or goes gives its folder a new date. */
  async #dateFolders() {
    for (const rows of this.store.pages())
      for (const { kind, path, modified } of rows) {
        if (kind !== "folder" || !modified || !this.#inside(path)) continue;
        const date = new Date(modified);
        await lutimes(this.#local(path), date, date).catch(() => undefined);
      }
  }
  #belowMissingFolder(path: string): boolean {
    if (this.#topUnread) return true;
    for (let end = path.lastIndexOf("/"); end > 0; end = path.lastIndexOf("/", end - 1))
      if (this.store.get(path.slice(0, end))?.kind === "missing") return true;
    return false;
  }
  async #unchanged(row: TreeRow, left: BigIntStats): Promise<boolean> {
    if (row.kind !== "file") return row.kind === "folder" && left.isDirectory();
    if (!left.isFile()) return false;
    return row.local === localStamp(left) || (await hashLocalFile(this.#local(row.path), this.#signal)).sha256 === row.sha256;
  }
}

/**
 * Moves a finished download to its name without replacing anything: a link refuses an existing name. File systems
 * without links, as on many external disks, first take the name with an empty file of their own.
 */
function placeFile(part: string, target: string): boolean {
  try {
    try {
      linkSync(part, target);
    } catch (error) {
      if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK"].includes(errorCode(error))) throw error;
      closeSync(openSync(target, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600));
      renameSync(part, target);
      return true;
    }
  } catch (error) {
    if (errorCode(error) === "EEXIST") return false;
    throw error;
  }
  // Before the file is looked at: removing the second name counts as a change of the file.
  unlinkSync(part);
  return true;
}

/** The list appears whole or not at all, and only at the end of a run. */
async function writeList(store: TreeStore, layout: TreeLayout, source: string) {
  const file = join(layout.work, "list.jsonl");
  await rm(file, { force: true });
  const handle = await open(file, "wx", 0o600);
  try {
    await handle.appendFile(
      `${JSON.stringify({ format: LIST_FORMAT, version: 1, source, ...store.totals(), neverListed: NEVER_LISTED })}\n`,
    );
    for (const rows of store.pages(1_000)) await handle.appendFile(rows.map((row) => `${JSON.stringify(listLine(row))}\n`).join(""));
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(file, layout.list);
}
const listLine = (row: TreeRow) => {
  if (row.kind === "file")
    return { type: "file", path: row.path, size: row.size, sha256: row.sha256, stamp: row.stamp, modified: row.modified };
  if (row.kind === "folder") return { type: "folder", path: row.path, modified: row.modified };
  return { type: row.kind, path: row.path, reason: row.reason ?? "", ...(row.entries > 1 ? { entries: row.entries } : {}) };
};
