import { importOnDemand } from "@k2b/cloud/browser/reload";
import { prompts, toast } from "@k2b/ui";
import { apiClient } from "../api/client";
import { BATCH_LIMIT } from "../contracts";
import { UploadTransferError, uploadRequestFailure, uploadResponseFailure } from "../upload-transfer";
import { useFilesMessages } from "./messages";
import type { ReplaceAnswer, ReplaceQuestion } from "./ReplaceDialog";
import { type UploadMessages, uploadFailureReason, useUploadMessages } from "./upload-messages";
import { createUploadQueue, type UploadItem, type UploadQueue } from "./upload-queue";
import { requestSignal, UploadConflict, uploadFile } from "./uploads";

/** One pick or drop into one storage folder. An answer about existing names holds for the files it counted. */
export type FilesUploadGroup = {
  baseId: string;
  root: string;
  /** Folders to recreate below the root before the first file, parents first. */
  folders: readonly string[];
  /** Every file of the group, below the root. */
  files: readonly string[];
  /** Those of `folders` that cannot be made because a file has their name; nothing can go into them. */
  notFolders: Set<string>;
  /** Whether the storage keeps what a replaced file held as a version. */
  versioned: boolean;
  /** What happens to a file whose name exists, unless it is in `replace`. */
  existing: "ask" | "skip";
  /** The files the person agreed to replace; no other one ever is. */
  replace: Set<string>;
  /** The files this group has put there itself, which are not in its way. */
  stored: Set<string>;
};
export type FilesUploads = UploadQueue<FilesUploadGroup>;

const below = (root: string, path: string) => (root ? `${root}/${path}` : path);
const nameOf = (path: string) => path.split("/").at(-1)!;
const inside = (path: string, folder: string) => path.startsWith(`${folder}/`);
/** The folder on the way to this path that cannot be made. */
const blockedBy = (group: FilesUploadGroup, path: string) => [...group.notFolders].find((folder) => inside(path, folder));
export type NamesTaken = { files: Set<string>; folders: Set<string> };

/** Asks whether existing files are replaced; null when the question was dismissed, its signal aborted or it could not load. */
export async function askReplace(question: ReplaceQuestion): Promise<ReplaceAnswer | null> {
  const dialog = await importOnDemand(() => import("./ReplaceDialog"));
  return dialog && !question.signal.aborted ? dialog.openReplaceDialog(question) : null;
}

/**
 * What stands at these paths in the storage now, so a question counts what is there and not what the page has listed.
 * The check of the folder batch looks each path up and creates nothing: a file there is a conflict, a folder exists.
 */
export async function namesTaken(baseId: string, root: string, files: readonly string[], fallback: string, signal: AbortSignal) {
  const taken: NamesTaken = { files: new Set(), folders: new Set() };
  const byPath = new Map(files.map((file) => [below(root, file), file]));
  const paths = [...byPath.keys()];
  for (let start = 0; start < paths.length; start += BATCH_LIMIT) {
    const response = await apiClient.bases[":baseId"].directories.batch
      .$post(
        { param: { baseId }, json: { paths: paths.slice(start, start + BATCH_LIMIT), dryRun: true } },
        { init: { signal: requestSignal(signal) } },
      )
      .catch((error) => {
        throw uploadRequestFailure(error, fallback, signal);
      });
    if (!response.ok) throw await uploadResponseFailure(response, fallback);
    for (const result of (await response.json()).results) {
      const file = byPath.get(result.path);
      if (file === undefined) continue;
      if (result.state === "existing") taken.folders.add(file);
      if (result.state === "failed" && result.error === "path_conflict") taken.files.add(file);
    }
  }
  return taken;
}

/** As `namesTaken`; null where the server refuses to check these paths, such as one that is too long. */
const lookUp = (group: FilesUploadGroup, paths: readonly string[], fallback: string, signal: AbortSignal) =>
  namesTaken(group.baseId, group.root, paths, fallback, signal).catch((error) => {
    if (error instanceof UploadTransferError && error.kind === "final") return null;
    throw error;
  });

/** Makes these folders of a group, parents first, and notes in `notFolders` those whose name a file has. */
export async function makeFolders(group: FilesUploadGroup, folders: readonly string[], fallback: string, signal: AbortSignal) {
  const notFolders = new Set([...group.notFolders].filter((folder) => !folders.includes(folder)));
  let found: NamesTaken | null = null;
  for (const folder of folders) {
    if (found?.folders.has(folder) || [...notFolders].some((other) => inside(folder, other))) continue;
    if (!found?.files.has(folder)) {
      const response = await apiClient.bases[":baseId"].directories
        .$post({ param: { baseId: group.baseId }, json: { path: below(group.root, folder) } }, { init: { signal: requestSignal(signal) } })
        .catch((error) => {
          throw uploadRequestFailure(error, fallback, signal);
        });
      if (response.ok) continue;
      if ((response.status as number) !== 409) throw await uploadResponseFailure(response, fallback);
      // The name is taken, by a folder or by a file: one look tells it for all folders.
      found = await lookUp(group, folders, fallback, signal);
    }
    if (found?.files.has(folder)) notFolders.add(folder);
  }
  group.notFolders = notFolders;
}

/**
 * The question of a group about the files in its way: those it has not put there itself and nobody agreed to replace.
 * A file that cannot arrive, because a folder has its name or a file the name of its folder, is neither new nor there:
 * the question leaves it out, and the upload says why it failed.
 */
export const replaceQuestion = (group: FilesUploadGroup, taken: NamesTaken, signal: AbortSignal): ReplaceQuestion => ({
  names: [...taken.files].map(nameOf),
  total: group.files.filter((file) => !group.replace.has(file) && !taken.folders.has(file) && !blockedBy(group, file)).length,
  versioned: group.versioned,
  signal,
});

/** Keeps the answer: agreed files are replaced, and only these; a name that turns up later is asked about again. */
export const keepAnswer = (group: FilesUploadGroup, taken: ReadonlySet<string>, answer: ReplaceAnswer) => {
  if (answer === "skip") group.existing = "skip";
  else for (const file of taken) group.replace.add(file);
};

/** How the server refuses to replace what may be a folder by now. */
const refusesFolder = (error: unknown) =>
  error instanceof UploadTransferError && error.kind === "final" && (error.code === "not_file" || error.code === "path_conflict");

/** Says which folders were not made because a file has their name. */
export const toastNotFolders = (folders: readonly string[], u: UploadMessages) =>
  toast.error(u.notFolders(folders.map(nameOf)), { title: u.notFoldersTitle(folders.length) });

/** The upload queue of the Files workspace: Cloud authorizes each file, the bytes go straight to Filegate. */
export function createFilesUploads(): FilesUploads {
  const t = useFilesMessages();
  const u = useUploadMessages();
  /** Files that failed because of their folder: another try looks at the folder again. */
  const refused = new WeakSet<UploadItem>();
  return createUploadQueue<FilesUploadGroup>({
    prepare: async (group, signal) => {
      await makeFolders(group, group.folders, t().unavailable, signal);
      // A folder without files has no row that could say it.
      const lost = [...group.notFolders].filter((folder) => !group.files.some((file) => inside(file, folder)));
      if (lost.length) toastNotFolders(lost, u());
    },
    upload: async (group, item, { signal, onProgress, onPhase, alive }) => {
      let folder = blockedBy(group, item.path);
      if (folder !== undefined && refused.has(item)) {
        const again = group.folders.filter((other) => other === folder || inside(other, folder!));
        await makeFolders(group, again, t().unavailable, signal);
        folder = blockedBy(group, item.path);
      }
      if (folder !== undefined) {
        refused.add(item);
        throw new Error(u().fileThere(nameOf(folder)));
      }
      /** A folder with this name is no file that could be replaced or kept: the upload is not possible. */
      const refuseFolder = async () => {
        const own = await lookUp(group, [item.path], t().unavailable, signal);
        signal.throwIfAborted();
        if (own?.folders.has(item.path)) throw new Error(u().folderThere);
      };
      for (;;) {
        const onConflict = group.replace.has(item.path) ? "overwrite" : "error";
        try {
          const result = await uploadFile(group.baseId, below(group.root, item.path), item.file, {
            onConflict,
            signal,
            fallback: u().failed,
            onProgress,
            onPhase,
            onStarted: alive,
          });
          group.stored.add(item.path);
          return { status: "uploaded", path: result.entry.path };
        } catch (error) {
          const taken = error instanceof UploadConflict;
          if (!taken && !(onConflict === "overwrite" && refusesFolder(error))) throw error;
          onPhase(null);
          if (!taken || group.existing === "skip") {
            await refuseFolder();
            if (!taken) throw error;
            return { status: "skipped" };
          }
          const open = group.files.filter((file) => !group.stored.has(file) && !group.replace.has(file));
          const found = await lookUp(group, open, t().unavailable, signal);
          signal.throwIfAborted();
          if (!found || found.folders.has(item.path)) await refuseFolder();
          // the server just refused this name, whatever the check could see of it
          const inTheWay = new Set(open.filter((file) => file === item.path || found?.files.has(file)));
          // Where the server refuses the check, the other files are unknown: the question and its answer are about this one.
          const question = found
            ? replaceQuestion(group, { ...found, files: inTheWay }, signal)
            : { names: [nameOf(item.path)], total: 1, versioned: group.versioned, signal };
          // A cancel or the workspace leaving closes the question with the upload.
          const decided = await askReplace(question);
          signal.throwIfAborted();
          if (!decided) return { status: "cancel" };
          if (found || decided === "overwrite") keepAnswer(group, inTheWay, decided);
          if (decided === "overwrite") continue;
          // a folder may have taken the name while the question stood
          await refuseFolder();
          return { status: "skipped" };
        }
      }
    },
    reason: (error) => uploadFailureReason(error, u()),
    confirmLeave: () => prompts.confirm(u().leave),
  });
}
