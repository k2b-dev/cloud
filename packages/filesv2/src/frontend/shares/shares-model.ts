import type { ShareAccessCounts } from "../../activity-contracts";
import type { BaseSummary, BasesResult, FileEntry, SharePage, ShareView } from "../../contracts";

/** The tab of the shares list: links that still work, or those that expired or were revoked. */
export type SharesTab = "active" | "ended";

/** What the server loads for the person's shares on v2 (cloud-dev/files-v2-mockup v4, image 18); plain types. */
export type FilesSharesProps = {
  bases: BaseSummary[];
  issues: BasesResult["issues"];
  /** The first page of the person's links and upload inboxes, newest first; null when it could not be read. */
  page: SharePage | null;
  shareCount: number | null;
  tab: SharesTab;
  /** The link open beside the list, from the address (`share`). */
  open: ShareView | null;
  openFailed?: boolean;
  /** Its accesses of the last 30 days; null when they could not be read. */
  access: ShareAccessCounts | null;
  /** The first things it shares as they are now (name, size, preview); one that could not be read is not there. */
  openEntries: FileEntry[];
  /** The search over the links, from the address (`q`). */
  q: string;
  /** The server's time and zone, so the server and the browser show the same days and times. */
  now: string;
  timeZone: string;
};

/** Days the accesses of an open link reach back, today included. */
export const ACCESS_DAYS = 30;
/** Things of an open link read with their size and preview; the rest stand by name. */
export const CONTENT_SHOWN = 5;
