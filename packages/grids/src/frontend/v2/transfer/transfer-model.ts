/**
 * What the import reports while the file goes up and the job checks it and rebuilds a base from it (slice 9): every
 * step as a stable code with its numbers, never a sentence, so the words come from the screen's catalog in the page's
 * language. A check without its numbers (the transfers API does not report them yet) says the same without them.
 */
export type ImportCheck =
  | { code: "upload"; state: CheckState; sent: number; total: number }
  | { code: "is-base"; state: CheckState }
  | { code: "readable"; state: CheckState; records?: number }
  | { code: "sums"; state: CheckState }
  | { code: "search"; state: CheckState; done?: number; total?: number }
  | { code: "sum-mismatch"; state: "failed"; record: string; field: string; list: string }
  | { code: "foreign-triggers"; state: "failed" };

export type CheckState = "done" | "running" | "failed";

/** A file chosen for a new base: its name and size in bytes. */
export type TransferFile = { name: string; bytes: number };

/**
 * Why an import stopped or waits, as a stable code: a failed import created nothing (`changed-outside`: a check found
 * the file changed outside Grids; `not-a-base`; `gone`: the uploaded file is no longer kept; `too-large`: larger than
 * a base may be; `busy`: the person's transfers are full; `denied`: the person may not start or change this transfer;
 * `failed`: anything else). A paused upload waits for the connection (`connection`) or for its file again after a
 * reload (`refile`; `wrong-file`: another name, size or content).
 */
export type ImportReason =
  | "changed-outside"
  | "not-a-base"
  | "gone"
  | "too-large"
  | "busy"
  | "denied"
  | "failed"
  | "connection"
  | "refile"
  | "wrong-file";

/**
 * The import as the screen shows it: running (some steps still open), ready (all done), paused (the upload waits, see
 * `reason`), or failed (nothing created, see `reason`).
 */
export type ImportJob = {
  file: TransferFile;
  status: "running" | "ready" | "paused" | "failed";
  checks: ImportCheck[];
  reason?: ImportReason;
};

/** A failed import that may work when it runs again; the others need another file. */
export const retryable = (reason: ImportReason | undefined) => reason === "busy" || reason === "failed";

/** The base the export dialog writes: its name, sign and what the file holds. */
export type ExportBase = {
  name: string;
  sign: { icon: string; color?: string };
  /** The name of the file the download gets, such as `werkstatt-2026-11-30.sqlite`. */
  fileName: string;
  /** The size of the database file in bytes. */
  bytes: number;
  tables: number;
  /** The size of the base's files in bytes; 0 when it has none, and the choice to add them stays away. */
  filesBytes: number;
};
