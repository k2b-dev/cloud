import { percent, type UploadBatch, type UploadRow } from "../upload-batch";
import type { useUploadMessages } from "../upload-messages";

type UploadWords = ReturnType<ReturnType<typeof useUploadMessages>>;

/** One file of an upload as the folder's tray shows it; the tray's row (`ProgressTrayRow`) without its mark and deed. */
export type TrayFile = {
  key: string;
  /** The row's id in its batch, for "Erneut". */
  id: number;
  label: string;
  state: "waiting" | "running" | "failed";
  detail?: string;
  error?: string;
};

/** What the folder's tray shows of an upload (cloud-dev/files-v2-mockup v4, image 06). */
export type TrayView = {
  title: string;
  summary: string;
  progress: number;
  files: TrayFile[];
  /** How many failed and how many still wait, beyond what the list shows. */
  failed: number;
  waiting: number;
  announce: string;
};

/**
 * Files the tray's list shows at most: the card is at most 420 px high, and less its head (56 px) and foot (40 px) it
 * holds eight rows of 40 px; the foot counts the rest.
 */
export const TRAY_FILES = 8;

/**
 * The tray of an upload: where it goes and how far it is, the files worth a look (those that failed, the one under way,
 * then the next waiting, in the order they were added, at most TRAY_FILES), and how many failed and wait in all.
 */
export function uploadTray(
  batch: UploadBatch,
  words: UploadWords,
  bytes: (value: number) => string,
  /** The time left in words, where the upload is long enough to say it (upload-estimate.ts). */
  remaining: string | null = null,
): TrayView {
  const done = percent(batch);
  const title =
    batch.phase === "cancelled"
      ? words.cancelled
      : batch.phase === "done"
        ? batch.target
          ? words.uploadedTo(batch.target.label)
          : words.uploaded
        : batch.target
          ? words.uploadingTo(batch.target.label)
          : words.uploading;
  const row = (file: UploadRow): TrayFile | null => {
    if (file.status === "failed")
      return { key: file.path, id: file.id, label: file.name, state: "failed", error: file.reason ?? words.failed };
    if (file.status === "working") {
      const detail = file.wait
        ? words.wait(file.wait)
        : file.phase === "finishing"
          ? words.finishingStatus
          : words.transferred({ sent: bytes(file.sent), size: bytes(file.size) });
      return { key: file.path, id: file.id, label: file.name, state: "running", detail };
    }
    if (file.status === "pending")
      return { key: file.path, id: file.id, label: file.name, state: "waiting", detail: words.status("pending") };
    return null;
  };
  // what needs a look first: what failed and what runs; then the next waiting, in the order the person added them
  const urgent: TrayFile[] = [];
  const next: TrayFile[] = [];
  let waiting = 0;
  for (const file of batch.rows) {
    if (file.status === "pending") waiting++;
    const shown = row(file);
    if (!shown) continue;
    if (shown.state === "waiting") {
      if (next.length < TRAY_FILES) next.push(shown);
    } else if (urgent.length < TRAY_FILES) urgent.push(shown);
  }
  const files = [...urgent, ...next].slice(0, TRAY_FILES);
  return {
    title,
    summary: [words.count({ done: batch.done, count: batch.count }), words.percent(done), remaining].filter(Boolean).join(" · "),
    progress: done / 100,
    files,
    failed: batch.failed,
    waiting,
    announce: words.announce({ kind: "progress", percent: done, done: batch.done, count: batch.count }),
  };
}
