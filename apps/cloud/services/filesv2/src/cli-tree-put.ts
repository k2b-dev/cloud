import { createHash } from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type CloudCliContext, type CloudCliText, cliText } from "@k2b/cloud/cli";
import type { ApiType } from "./api";
import type { AdminLocator } from "./cli-address";
import { REQUEST_TIMEOUT_MS } from "./cli-request";
import {
  hashLocalFile,
  interruptible,
  localStamp,
  PARALLEL_TRANSFERS,
  patiently,
  pause,
  reasonOf,
  statusOf,
  TaskPool,
  TreeStopError,
  treeProgress,
  treeRequest,
} from "./cli-tree-common";
import { RESERVED_FOLDER } from "./cli-tree-get";
import { readTreeList, type TreeLayout, TreeListError, type TreeRow, TreeStore, treeLayout } from "./cli-tree-store";
import { uploadFile } from "./cli-upload";
import {
  type AdminBrowseResult,
  BATCH_LIMIT,
  CHECKSUM_BYTES_LIMIT,
  type EntryResult,
  type FolderBatchResult,
  type PreparedStorage,
  type StoredChecksum,
  type UploadSession,
} from "./contracts";
import { UPLOAD_COMMIT_DEADLINE_MS, UploadTransferError, uploadResponseFailure } from "./upload-transfer";

export type RestoredTree = {
  folder: string;
  target: string;
  base: PreparedStorage["base"];
  backend: PreparedStorage["backend"];
  created: boolean;
  machine: boolean;
  files: number;
  folders: number;
  bytes: number;
  uploaded: number;
  replaced: number;
  /** Files that were there already with the same content. */
  same: number;
  problems: { path: string; reason: string }[];
  /** Entries at the destination that the save does not hold. They stay as they are. */
  extra: string[];
};
/** What is wrong with the folder itself. Nothing was sent. */
export class TreeCheckError extends Error {
  constructor(
    message: string,
    readonly problems: { path: string; reason: string }[],
  ) {
    super(message);
  }
}

const texts = {
  linked: {
    en: "it is a link or a special file and is not followed",
    de: "es ist ein Link oder eine besondere Datei und wird nicht verfolgt",
  },
  unlisted: { en: "it is not in the list", de: "es steht nicht in der Liste" },
  absent: { en: "it is in the list, but not in the folder", de: "es steht in der Liste, fehlt aber im Ordner" },
  altered: { en: "its content differs from the list", de: "der Inhalt weicht von der Liste ab" },
  kind: { en: "the list names something else here", de: "die Liste nennt hier etwas anderes" },
  different: {
    en: "the storage holds a different file here, which was not replaced (--replace replaces it)",
    de: "in der Ablage liegt hier eine andere Datei, die nicht ersetzt wurde (--replace ersetzt sie)",
  },
  directory: { en: "the storage holds a folder with this name", de: "in der Ablage liegt ein Ordner mit diesem Namen" },
  notFolder: { en: "the storage holds a file with this name", de: "in der Ablage liegt eine Datei mit diesem Namen" },
  unproven: {
    en: "the stored content differs from the list after the upload",
    de: "der gespeicherte Inhalt weicht nach dem Hochladen von der Liste ab",
  },
} satisfies Record<string, CloudCliText>;

/** Cloud is gone or no longer accepts this account. Every further file would fail the same way. */
const endsTheUpload = (error: unknown) => {
  const failure = error instanceof Error ? error.cause : undefined;
  if (error instanceof TreeStopError) return true;
  if (!(failure instanceof UploadTransferError)) return false;
  if (failure.kind === "network" || failure.kind === "stalled") return true;
  const answer = failure.cause;
  return typeof answer === "object" && answer !== null && "status" in answer && (answer.status === 401 || answer.status === 403);
};

/** The first bytes at which object storage may refuse a path, because its index holds the path and the folder above it. */
const LONG_PATH_BYTES = 1_000;
const MAX_PATH_BYTES = 4_096;
/** Collisions with other work on the same storage. The same request succeeds a moment later. */
const TEMPORARY_CODES = ["operation_conflict", "operation_busy", "unavailable"];
const FOLDER_RETRY_DELAYS_MS = [500, 2_000, 5_000, 15_000] as const;

const partsOf = (row: TreeRow): string[] => (row.parts ? row.parts.split(",") : []);

export async function restoreTree(
  ctx: CloudCliContext,
  input: { locator: AdminLocator; path: string; target: string; folder: string; replace: boolean },
): Promise<RestoredTree> {
  const t = (text: CloudCliText) => cliText(ctx, text);
  const { locator } = input;
  if (locator.area === "freeipa")
    throw new Error(
      t({
        en: "Files under freeipa/ belong to Linux identities. The administration cannot upload into them.",
        de: "Dateien unter freeipa/ gehören Linux-Identitäten. Die Administration kann dort nichts hochladen.",
      }),
    );
  if (!("name" in locator))
    throw new Error(
      t({
        en: "An archive cannot be changed. Name the storage of an account or a group.",
        de: "Ein Archiv lässt sich nicht ändern. Gib die Ablage eines Kontos oder einer Gruppe an.",
      }),
    );
  if (input.path.split("/")[0] === RESERVED_FOLDER)
    throw new Error(t({ en: "The trash of a storage takes no upload.", de: "Der Papierkorb einer Ablage nimmt keinen Upload an." }));
  const layout = treeLayout(resolve(input.folder));
  const listed = await lstat(layout.list).catch(() => null);
  if (!listed?.isFile()) {
    const interrupted = await lstat(layout.save).catch(() => null);
    throw new Error(
      interrupted
        ? t({
            en: "The save in this folder did not finish. Run the same admin files get --recursive again first.",
            de: "Die Sicherung in diesem Ordner ist nicht fertig. Führe zuerst dasselbe admin files get --recursive erneut aus.",
          })
        : t({
            en: "This folder has no list.jsonl. Name the folder that admin files get --recursive wrote.",
            de: "In diesem Ordner fehlt list.jsonl. Gib den Ordner an, den admin files get --recursive geschrieben hat.",
          }),
    );
  }
  // One state for each destination, so a folder can go into two storages without mixing them up.
  const state = join(
    layout.work,
    `upload-${createHash("sha256")
      .update(JSON.stringify([ctx.options.server, locator, input.path]))
      .digest("hex")
      .slice(0, 16)}.sqlite`,
  );
  const store = TreeStore.open(state);
  if (!store) throw new Error(t({ en: "Another command works with this folder.", de: "Ein anderer Befehl arbeitet mit diesem Ordner." }));
  let finished = false;
  try {
    return await interruptible(ctx, async (signal) => {
      await readList(store, layout).catch((error: unknown) => {
        throw error instanceof TreeListError ? new Error(t(error.text)) : error;
      });
      await checkFolder(ctx, store, layout, signal);
      if (store.hasProblems())
        throw new TreeCheckError(
          t({
            en: "The folder does not match its list. Nothing was uploaded.",
            de: "Der Ordner passt nicht zu seiner Liste. Es wurde nichts hochgeladen.",
          }),
          store.problems(),
        );
      const result = await upload(ctx, store, layout, { ...input, locator }, signal);
      finished = result.problems.length === 0;
      return result;
    });
  } finally {
    store.close();
    // Without a problem there is nothing to go on with. Otherwise the next run finds its checked files and open uploads.
    if (finished) TreeStore.remove(state);
  }
}

async function readList(store: TreeStore, layout: TreeLayout) {
  const lines = readTreeList(layout.list);
  let rows: TreeRow[] = [];
  const flush = () => {
    store.transaction(() => {
      for (const row of rows) {
        const known = store.get(row.path);
        if (known?.run === store.run) throw duplicate(row.path);
        const same = known?.kind === row.kind && known.sha256 === row.sha256 && known.size === row.size;
        // The earlier check of an unchanged local file still counts; whether it is there is looked at again.
        store.put(row.path, same ? { ...row, parts: known.parts, local: known.local } : row);
      }
    });
    rows = [];
  };
  for (;;) {
    const next = await lines.next();
    if (next.done) break;
    const line = next.value;
    rows.push({
      path: line.path,
      kind: line.type,
      size: line.type === "file" ? line.size : 0,
      sha256: line.type === "file" ? line.sha256 : null,
      reason: line.type === "missing" ? line.reason : null,
      stamp: null,
      parts: null,
      run: 0,
      local: null,
      inode: null,
      state: null,
    });
    if (rows.length === 1_000) flush();
  }
  flush();
  for (const page of store.pages("")) for (const row of page) if (row.run !== store.run) store.remove(row.path);
}
const duplicate = (path: string) => new TreeListError({ en: `The list names "${path}" twice.`, de: `Die Liste nennt „${path}“ zweimal.` });

/** Looks at every local entry before anything is sent: what is missing, changed or unknown to the list is named. */
async function checkFolder(ctx: CloudCliContext, store: TreeStore, layout: TreeLayout, signal: AbortSignal) {
  const t = (text: CloudCliText) => cliText(ctx, text);
  const problem = (path: string, text: CloudCliText) => store.problem(path, t(text));
  const root = await lstat(layout.files).catch(() => null);
  if (!root?.isDirectory())
    throw new Error(t({ en: "The folder files is missing beside list.jsonl.", de: "Neben list.jsonl fehlt der Ordner files." }));
  const pool = new TaskPool(PARALLEL_TRANSFERS, signal);
  let checked = 0;
  const progress = treeProgress(ctx, () => ({ en: `Checking the folder: ${checked} files`, de: `Ordner prüfen: ${checked} Dateien` }));
  /** The list writes a name as the storage does. Some file systems return its letters in another composition. */
  const listedAs = (path: string) => {
    if (store.get(path)) return path;
    const composed = path.normalize("NFC");
    return store.get(composed) ? composed : path;
  };
  try {
    const folders: { listed: string; local: string }[] = [{ listed: "", local: layout.files }];
    for (let folder = folders.pop(); folder; folder = folders.pop()) {
      signal.throwIfAborted();
      for (const entry of await readdir(folder.local, { withFileTypes: true })) {
        const path = listedAs(folder.listed ? `${folder.listed}/${entry.name}` : entry.name);
        const local = join(folder.local, entry.name);
        const row = store.get(path);
        if (entry.isDirectory()) {
          if (!row) problem(path, texts.unlisted);
          else if (row.kind === "file") problem(path, texts.kind);
          else {
            store.setState(path, "present");
            folders.push({ listed: path, local });
          }
          continue;
        }
        if (!entry.isFile()) {
          // What the save itself could not take is known already and does not stop the rest.
          if (row?.kind !== "missing") problem(path, texts.linked);
          continue;
        }
        if (!row) {
          problem(path, texts.unlisted);
          continue;
        }
        if (row.kind === "missing") continue;
        if (row.kind !== "file") {
          problem(path, texts.kind);
          continue;
        }
        await pool.add(async () => {
          const stamp = localStamp(await lstat(local));
          let parts = row.local === stamp ? row.parts : null;
          if (parts === null) {
            const hash = await hashLocalFile(local, signal);
            if (hash.size !== row.size || hash.sha256 !== row.sha256) return problem(path, texts.altered);
            parts = hash.parts.join(",");
          }
          store.put(path, { ...row, parts, local: stamp, stamp: local, state: "present" });
          checked++;
        });
      }
    }
    await pool.drain();
    for (const rows of store.pages(""))
      for (const row of rows)
        if (row.kind !== "missing" && row.state !== "present" && !store.hasProblem(row.path)) problem(row.path, texts.absent);
  } finally {
    progress.done();
    await pool.settle();
  }
}

type Compared = { kind: "missing" | "directory" | "different" | "same"; revision?: string };

async function upload(
  ctx: CloudCliContext,
  store: TreeStore,
  layout: TreeLayout,
  input: { locator: Extract<AdminLocator, { name: string }>; path: string; target: string; replace: boolean },
  signal: AbortSignal,
): Promise<RestoredTree> {
  const client = ctx.createApiClient<ApiType>("/api/filesv2").admin;
  const api = client.files;
  const t = (text: CloudCliText) => cliText(ctx, text);
  const problem = (path: string, reason: CloudCliText | string) => store.problem(path, typeof reason === "string" ? reason : t(reason));
  const storage = await treeRequest<PreparedStorage>(
    ctx,
    signal,
    (deadline) => api.storage.$post({ json: input.locator }, { init: { signal: deadline } }),
    UPLOAD_COMMIT_DEADLINE_MS,
  );
  const baseId = storage.base.id;
  const remote = (path: string) => (input.path ? `${input.path}/${path}` : path);
  const count = { uploaded: 0, replaced: 0, same: 0, done: 0 };
  const totals = store.totals();
  // What the save already missed is still missing, and the command must not end as if it were not.
  for (const rows of store.pages("kind = 'missing'"))
    for (const row of rows)
      problem(row.path, `${t({ en: "missing in the save:", de: "fehlt in der Sicherung:" })} ${row.reason ?? ""}`.trim());

  /** The storage has no answer of its own for a path that is too long, so its unexpected failure is explained here. */
  const refusal = (path: string, failure: { unexpected: boolean; message: string }) => {
    const bytes = Buffer.byteLength(remote(path));
    if (bytes <= MAX_PATH_BYTES && !(failure.unexpected && bytes > LONG_PATH_BYTES)) return failure.message;
    return t({
      en: `the path is too long for this storage (${bytes} bytes); shorten the names of the folders above it`,
      de: `der Pfad ist zu lang für diese Ablage (${bytes} Bytes); kürze die Namen der Ordner darüber`,
    });
  };
  const uploadRefusal = (path: string, error: unknown) => {
    const answer = error instanceof Error && error.cause instanceof UploadTransferError ? error.cause.cause : undefined;
    const unexpected = typeof answer === "object" && answer !== null && "status" in answer && answer.status === 500;
    return refusal(path, { unexpected, message: reasonOf(error) });
  };

  await createFolders();
  const progress = treeProgress(ctx, () => ({
    en: `Uploading: ${count.done} of ${totals.files} files`,
    de: `Hochladen: ${count.done} von ${totals.files} Dateien`,
  }));
  const pool = new TaskPool(PARALLEL_TRANSFERS, signal);
  try {
    // Uploads run on across pages, so one large file never holds back the small ones after it.
    let sent: TreeRow[] = [];
    /** Only what the storage now reads back proves an upload. */
    const prove = async () => {
      const batch = sent;
      sent = [];
      const after = await compare(batch);
      for (const row of batch) {
        const found = after.get(row.path);
        if (found && found.kind !== "same") problem(row.path, texts.unproven);
      }
    };
    for (const rows of store.pages("kind = 'file'", BATCH_LIMIT)) {
      const reachable = rows.filter((row) => row.state !== "blocked");
      count.done += rows.length - reachable.length;
      const before = await compare(reachable);
      for (const row of reachable) {
        const found = before.get(row.path);
        if (!found || !(found.kind === "missing" || (found.kind === "different" && input.replace))) count.done++;
        if (!found) continue;
        if (found.kind === "same") count.same++;
        else if (found.kind === "directory") problem(row.path, texts.directory);
        else if (found.kind === "different" && !input.replace) problem(row.path, texts.different);
        else
          await pool.add(async () => {
            try {
              await send(row, found.kind === "different" ? found.revision : undefined);
              sent.push(row);
              if (found.kind === "different") count.replaced++;
              else count.uploaded++;
            } catch (error) {
              signal.throwIfAborted();
              if (endsTheUpload(error)) throw error;
              problem(row.path, uploadRefusal(row.path, error));
            }
            count.done++;
          });
      }
      if (sent.length >= BATCH_LIMIT) await prove();
    }
    await pool.drain();
    await prove();
  } finally {
    progress.done();
    await pool.settle();
  }
  const extra = await entriesBeyondTheList();
  return {
    folder: layout.folder,
    target: input.target,
    ...storage,
    files: totals.files,
    folders: totals.folders,
    bytes: totals.bytes,
    uploaded: count.uploaded,
    replaced: count.replaced,
    same: count.same,
    problems: store.problems(),
    extra,
  };

  async function createFolders() {
    /** Nothing below a folder that could not be created is sent. The folder is named once, with what it holds back. */
    const lost = (own: string, reason: string) => {
      const files = store.block(own);
      problem(
        own,
        files
          ? `${reason} ${t({ en: `(${files} files in it were not uploaded)`, de: `(${files} Dateien darin wurden nicht hochgeladen)` })}`
          : reason,
      );
    };
    const own = (path: string) =>
      path.startsWith(`${input.path}/`) || !input.path ? path.slice(input.path ? input.path.length + 1 : 0) : "";
    const request = async (paths: string[]): Promise<void> => {
      let retries = 0;
      for (let left = paths; left.length > 0; ) {
        let answer: FolderBatchResult;
        try {
          answer = await treeRequest<FolderBatchResult>(
            ctx,
            signal,
            (deadline) => api.folders.$post({ json: { baseId, paths: left } }, { init: { signal: deadline } }),
            UPLOAD_COMMIT_DEADLINE_MS,
          );
        } catch (error) {
          signal.throwIfAborted();
          const name = own(left[0]!);
          if (error instanceof TreeStopError || statusOf(error) === 403 || !name) throw error;
          // One path that Cloud refuses must not hide the others.
          if (left.length === 1) return lost(name, refusal(name, { unexpected: statusOf(error) === 500, message: reasonOf(error) }));
          const half = Math.ceil(left.length / 2);
          await request(left.slice(0, half));
          left = left.slice(half).filter((path) => store.get(own(path))?.state !== "blocked");
          continue;
        }
        const failed = answer.results.find((result) => result.state === "failed");
        if (!failed) return;
        const delay = FOLDER_RETRY_DELAYS_MS[retries];
        if (TEMPORARY_CODES.includes(failed.error ?? "") && delay !== undefined) {
          retries++;
          await pause(delay, signal);
          continue;
        }
        const name = own(failed.path);
        if (!name) throw new Error(`${failed.path}: ${failed.message ?? failed.error}`);
        lost(
          name,
          failed.error === "path_conflict"
            ? t(texts.notFolder)
            : refusal(name, { unexpected: failed.error === "operation_unresolved", message: failed.message ?? failed.error ?? "" }),
        );
        left = left.filter((path) => path !== failed.path && !path.startsWith(`${failed.path}/`));
      }
    };
    // The folder that takes the tree may be new as well.
    const above = input.path.split("/").filter(Boolean);
    if (above.length) await request(above.map((_, index) => above.slice(0, index + 1).join("/")));
    // Path order puts every folder before what it holds. A folder that the save could not read to its end still holds files.
    for (const kind of ["kind = 'folder'", "kind = 'missing'"] as const)
      for (const rows of store.pages(kind, BATCH_LIMIT))
        await request(rows.filter((row) => row.state === "present").map((row) => remote(row.path)));
  }

  /** Compares the stored content with the checked local one. A file that could not be compared is named and left out. */
  async function compare(rows: TreeRow[]): Promise<Map<string, Compared>> {
    const result = new Map<string, Compared>();
    const byRemote = new Map(rows.map((row) => [remote(row.path), row]));
    const ask = async (items: { path: string; offset: number; length: number }[]): Promise<StoredChecksum[]> => {
      try {
        const answer = await treeRequest<{ items: StoredChecksum[] }>(
          ctx,
          signal,
          (deadline) => api.checksums.$post({ json: { baseId, items } }, { init: { signal: deadline } }),
          UPLOAD_COMMIT_DEADLINE_MS,
        );
        if (answer.items.length !== items.length)
          throw new Error(t({ en: "Unexpected answer from Cloud.", de: "Unerwartete Antwort von Cloud." }));
        return answer.items;
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof TreeStopError || statusOf(error) === 403) throw error;
        // One changing or unreadable file must not hide the others.
        if (items.length > 1) {
          const half = Math.ceil(items.length / 2);
          return [...(await ask(items.slice(0, half))), ...(await ask(items.slice(half)))];
        }
        for (const item of items) {
          const row = byRemote.get(item.path)!;
          problem(row.path, reasonOf(error));
          failed.add(row.path);
        }
        return [];
      }
    };
    const failed = new Set<string>();
    if (rows.length === 0) return result;
    // First only what is there: a file of another size need not be read.
    const parts: { path: string; offset: number; length: number; sha256: string; revision: string }[] = [];
    for (const found of await ask(rows.map((row) => ({ path: remote(row.path), offset: 0, length: 0 })))) {
      const row = byRemote.get(found.path)!;
      if (found.kind !== "file") result.set(row.path, { kind: found.kind });
      else if (found.size !== row.size) result.set(row.path, { kind: "different", revision: found.revision });
      else {
        result.set(row.path, { kind: "same", revision: found.revision });
        if (row.size > 0)
          partsOf(row).forEach((sha256, index) => {
            const offset = index * CHECKSUM_BYTES_LIMIT;
            parts.push({
              path: found.path,
              offset,
              length: Math.min(CHECKSUM_BYTES_LIMIT, row.size - offset),
              sha256,
              revision: found.revision,
            });
          });
      }
    }
    const readers = new TaskPool(PARALLEL_TRANSFERS, signal);
    const read = (batch: typeof parts) =>
      readers.add(async () => {
        const answers = await ask(batch.map(({ path, offset, length }) => ({ path, offset, length })));
        // Several parts of one file come in the order they were asked for.
        const wanted = Map.groupBy(batch, (part) => part.path);
        for (const found of answers) {
          const part = wanted.get(found.path)!.shift()!;
          const row = byRemote.get(found.path)!;
          if (found.kind !== "file") result.set(row.path, { kind: found.kind });
          else if (found.revision !== part.revision || found.length !== part.length || found.sha256 !== part.sha256)
            result.set(row.path, { kind: "different", revision: found.revision });
        }
      });
    let batch: typeof parts = [];
    let bytes = 0;
    for (const part of parts) {
      if (batch.length === BATCH_LIMIT || bytes + part.length > CHECKSUM_BYTES_LIMIT) {
        await read(batch);
        batch = [];
        bytes = 0;
      }
      batch.push(part);
      bytes += part.length;
    }
    if (batch.length) await read(batch);
    await readers.drain();
    for (const path of failed) result.delete(path);
    return result;
  }

  async function send(row: TreeRow, replaces: string | undefined) {
    const path = remote(row.path);
    const local = row.stamp!;
    const address = (id: string) =>
      new URL(`/api/filesv2/admin/files/uploads/${encodeURIComponent(id)}/content?${new URLSearchParams({ baseId })}`, ctx.options.server)
        .href;
    const request: typeof fetch = Object.assign(
      (url: RequestInfo | URL, init?: RequestInit) =>
        patiently(() => ctx.fetch(url instanceof Request ? url.url : String(url), init), init?.signal ?? signal),
      { preconnect: fetch.preconnect },
    );
    const read = async <T>(deadline: AbortSignal, ask: () => Promise<unknown>): Promise<T> => {
      const response = await patiently(ask as () => Promise<Response>, deadline);
      if (!response.ok) {
        const failure = await uploadResponseFailure(response, "Request failed");
        // The upload stays open after such a collision, and the next attempt goes on with it.
        throw TEMPORARY_CODES.includes(failure.code ?? "")
          ? new UploadTransferError(failure.message, "busy", response, failure.retryAfter, "cloud", failure.code)
          : failure;
      }
      const value = (await response.json()) as T;
      deadline.throwIfAborted();
      return value;
    };
    const id = (session: string) => ({ param: { id: session }, json: { baseId } });
    // The session key lies in the working state, where a second run of this command finds it.
    await uploadFile(
      {
        options: { ...ctx.options, output: "json" },
        getDefault: async (key) => store.fact(key),
        setDefault: async (key, value) => store.setFact(key, value),
        error: () => {},
      },
      local,
      {
        scope: JSON.stringify([baseId, path, row.sha256, replaces ?? null]),
        open: async (size, deadline, idempotencyKey) => {
          const session = await read<UploadSession>(deadline, () =>
            api.uploads.$post(
              {
                json: { baseId, path, size, idempotencyKey, onConflict: replaces ? "overwrite" : "error", expectedRevision: replaces },
              },
              { init: { signal: deadline } },
            ),
          );
          return { ...session, url: address(session.id) };
        },
        renew: async (session, deadline) => {
          await read<UploadSession>(deadline, () => api.uploads[":id"].lease.$post(id(session), { init: { signal: deadline } }));
          return { url: address(session) };
        },
        commit: (session, deadline) =>
          read<EntryResult>(deadline, () => api.uploads[":id"].commit.$post(id(session), { init: { signal: deadline } })),
        abort: async (session, deadline) => {
          await read(deadline, () => api.uploads[":id"].abort.$post(id(session), { init: { signal: deadline } }));
        },
      },
      { request, resumeAfterCancel: true },
    );
  }

  async function entriesBeyondTheList(): Promise<string[]> {
    const found: string[] = [];
    const prefix = input.path ? `${input.path}/` : "";
    store.queue("");
    for (let folder = store.nextFolder(); folder !== null; folder = store.nextFolder()) {
      let after: string | undefined;
      do {
        const page: AdminBrowseResult = await treeRequest<AdminBrowseResult>(
          ctx,
          signal,
          (deadline) =>
            client.entries.$get(
              { query: { ...input.locator, path: `${prefix}${folder}`.replace(/\/$/, ""), after } },
              { init: { signal: deadline } },
            ),
          REQUEST_TIMEOUT_MS,
        );
        for (const item of page.items) {
          if (item.path === RESERVED_FOLDER || !item.path.startsWith(prefix)) continue;
          const path = item.path.slice(prefix.length);
          const row = store.get(path);
          if (!row) found.push(item.directory ? `${path}/` : path);
          else if (item.directory && row.kind !== "file") store.queue(path);
        }
        after = page.next ?? undefined;
      } while (after !== undefined);
      store.folderDone(folder);
    }
    return found;
  }
}
