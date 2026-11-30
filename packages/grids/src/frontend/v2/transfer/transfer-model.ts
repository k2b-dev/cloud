/**
 * What the import job reports while it checks a file and rebuilds a base from it (slice 9): every check as a stable
 * code with its numbers, never a sentence, so the words come from the screen's catalog in the page's language.
 */
export type ImportCheck =
  | { code: "is-base"; state: CheckState }
  | { code: "readable"; state: CheckState; records: number }
  | { code: "sums"; state: CheckState }
  | { code: "search"; state: CheckState; done: number; total: number }
  | { code: "sum-mismatch"; state: "failed"; record: string; field: string; list: string }
  | { code: "foreign-triggers"; state: "failed" };

export type CheckState = "done" | "running" | "failed";

/** A file chosen for a new base: its name and size in bytes. */
export type TransferFile = { name: string; bytes: number };

/** The import as the screen shows it: running (some checks still open), ready (all done), or failed (nothing created). */
export type ImportJob = {
  file: TransferFile;
  status: "running" | "ready" | "failed";
  checks: ImportCheck[];
};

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
