import { hc } from "hono/client";
import type v2BasesApi from "../../../api/v2-bases";
import type { DestroyRecordsInput, ExpiredRecord } from "../../../v2/retention-contracts";
import type { ExpiredPage } from "../../../v2/retention-review";
import { failure } from "./api";

const client = hc<typeof v2BasesApi>("/api/grids/v2/bases");

/** One page of a base's review as the screen shows it: what the server read, from `GET …/retention/records`. */
export type ExpiredView = ExpiredPage;

/** The API takes at most this many drafts at a time (`DestroyRecordsInputSchema`). */
export const DESTROY_AT_ONCE = 20;
/** The drafts one page of the review shows; the API answers up to 1,000. */
export const REVIEW_PAGE = 100;

/** What became of one draft sent to be destroyed: gone, refused with the API's code, or stopped (503) to send again. */
export type Outcome = { ok: true } | { ok: false; code: string; status: number; message: string };

/** The key of a draft across the base's tables. */
export const draftKey = (entry: Pick<ExpiredRecord, "tableId" | "recordId">) => `${entry.tableId}:${entry.recordId}`;

export const readExpired = async (base: string, after: string | undefined, signal: AbortSignal): Promise<ExpiredView> => {
  const response = await client[":id"].retention.records.$get(
    { param: { id: base }, query: { after, limit: String(REVIEW_PAGE) } },
    { init: { signal } },
  );
  if (!response.ok) return failure(response);
  return response.json();
};

/** Sends the chosen drafts of one review (its generation) and answers each one's outcome by its key. */
export const destroyExpired = async (
  base: string,
  generation: number,
  items: DestroyRecordsInput["items"],
): Promise<Map<string, Outcome>> => {
  const response = await client[":id"].retention.destroy.$post({ param: { id: base }, json: { generation, items } });
  if (!response.ok) return failure(response);
  const body = await response.json();
  return new Map(
    body.entries.map((entry): [string, Outcome] => [
      draftKey(entry),
      entry.result.ok
        ? { ok: true }
        : { ok: false, code: entry.result.error.code, status: entry.result.error.status, message: entry.result.error.message },
    ]),
  );
};
