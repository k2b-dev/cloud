import type { BaseSummary, BasesResult, QuickPlace, TrashEntry } from "../../contracts";

/** What the server loads for the trash on v2 (cloud-dev/files-v2-mockup v4, image 19); plain types for the loader. */
export type FilesTrashProps = {
  bases: BaseSummary[];
  issues: BasesResult["issues"];
  /** The storage whose trash is shown; the head switches to the trash of every other one. */
  base: BaseSummary;
  /** The first page; null when it could not be read. */
  page: { entries: TrashEntry[]; next: string | null } | null;
  shareCount: number | null;
  /** The marked folders, for the sidebar's quick access. */
  quick: QuickPlace[];
  /** The server's time and zone, so the server and the browser show the same days and times. */
  now: string;
  timeZone: string;
};
