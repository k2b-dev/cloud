import { importOnDemand } from "@k2b/cloud/browser/reload";
import { prompts } from "@k2b/ui";
import { apiClient } from "../api/client";
import { BATCH_LIMIT } from "../contracts";
import { UploadTransferError, uploadRequestFailure, uploadResponseFailure } from "../upload-transfer";
import { useFilesMessages } from "./messages";
import type { ReplaceAnswer, ReplaceQuestion } from "./ReplaceDialog";
import { uploadFailureReason, useUploadMessages } from "./upload-messages";
import { createUploadQueue, type UploadQueue } from "./upload-queue";
import { requestSignal, UploadConflict, uploadFile } from "./uploads";

/** One pick or drop into one storage folder. An answer about existing names holds for the files it counted. */
export type FilesUploadGroup = {
  baseId: string;
  root: string;
  /** Folders to recreate below the root before the first file, parents first. */
  folders: readonly string[];
  /** Every file of the group, below the root. */
  files: readonly string[];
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
  const taken = { files: new Set<string>(), folders: new Set<string>() };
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

/** The question of a group about the files in its way: those it has not put there itself and nobody agreed to replace. */
export const replaceQuestion = (group: FilesUploadGroup, taken: ReadonlySet<string>, signal: AbortSignal): ReplaceQuestion => ({
  names: [...taken].map(nameOf),
  total: group.files.filter((file) => !group.replace.has(file)).length,
  versioned: group.versioned,
  signal,
});

/** Keeps the answer: agreed files are replaced, and only these; a name that turns up later is asked about again. */
export const keepAnswer = (group: FilesUploadGroup, taken: ReadonlySet<string>, answer: ReplaceAnswer) => {
  if (answer === "skip") group.existing = "skip";
  else for (const file of taken) group.replace.add(file);
};

/** The upload queue of the Files workspace: Cloud authorizes each file, the bytes go straight to Filegate. */
export function createFilesUploads(): FilesUploads {
  const t = useFilesMessages();
  const u = useUploadMessages();
  return createUploadQueue<FilesUploadGroup>({
    prepare: async (group, signal) => {
      for (const folder of group.folders) {
        const response = await apiClient.bases[":baseId"].directories
          .$post(
            { param: { baseId: group.baseId }, json: { path: below(group.root, folder) } },
            { init: { signal: requestSignal(signal) } },
          )
          .catch((error) => {
            throw uploadRequestFailure(error, t().unavailable, signal);
          });
        if (!response.ok && (response.status as number) !== 409) throw await uploadResponseFailure(response, t().unavailable);
      }
    },
    upload: async (group, item, { signal, onProgress, onPhase, alive }) => {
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
          if (!(error instanceof UploadConflict)) throw error;
          if (group.existing === "skip") return { status: "skipped" };
          onPhase(null);
          const open = group.files.filter((file) => !group.stored.has(file) && !group.replace.has(file));
          const taken = await namesTaken(group.baseId, group.root, open, t().unavailable, signal).catch((failure) => {
            if (failure instanceof UploadTransferError && failure.kind === "final") return null;
            throw failure;
          });
          signal.throwIfAborted();
          if (!taken) {
            // The server refused to check these paths, such as one that is too long: the question is about this file alone.
            const alone = await askReplace({ names: [nameOf(item.path)], total: 1, versioned: group.versioned, signal });
            signal.throwIfAborted();
            if (!alone) return { status: "cancel" };
            if (alone === "skip") return { status: "skipped" };
            group.replace.add(item.path);
            continue;
          }
          if (taken.folders.has(item.path)) throw new Error(u().folderThere);
          // the server just refused this name, whatever the check could see of it
          const inTheWay = new Set(open.filter((file) => file === item.path || taken.files.has(file)));
          // A cancel or the workspace leaving closes the question with the upload.
          const decided = await askReplace(replaceQuestion(group, inTheWay, signal));
          signal.throwIfAborted();
          if (!decided) return { status: "cancel" };
          keepAnswer(group, inTheWay, decided);
          if (decided === "skip") return { status: "skipped" };
        }
      }
    },
    reason: (error) => uploadFailureReason(error, u()),
    confirmLeave: () => prompts.confirm(u().leave),
  });
}
