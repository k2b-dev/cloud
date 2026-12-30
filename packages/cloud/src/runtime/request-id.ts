import { createHash } from "node:crypto";

/**
 * Whoever calls Cloud chooses `x-request-id`, so two requests of different accounts can carry the same ID. The ID that
 * an application sees in a request of a service account therefore ends with a mark of this account, and Cloud takes such
 * an ending off every ID that comes in. So an ID with the mark of an account was only ever seen in requests of this
 * account. The mark depends on nothing else: the same call sent again keeps its ID. It names nobody, as it cannot be
 * turned back into the account.
 */
export const REQUEST_ID_HEADER = "x-request-id";
/** Core tells the application it calls that Core itself made the ID for this one call. Counts only beside an invocation. */
export const REQUEST_ID_ISSUED_HEADER = "x-cloud-request-id-issued";

const USABLE = /^[\x21-\x7e]{1,200}$/;
const MARKS = /(?:~sa-[A-Za-z0-9_-]{11})+$/;

/** 1 to 200 visible ASCII characters: what Cloud passes on from one application to the next. */
export const isUsableRequestId = (value: unknown): value is string => typeof value === "string" && USABLE.test(value);

export const withoutAccountMark = (requestId: string): string => requestId.replace(MARKS, "");

/** The ID with the mark of this account. Null when the ID is not usable or has no room left for the mark. */
export const withAccountMark = (requestId: string | null, accountId: string): string | null => {
  if (!isUsableRequestId(requestId)) return null;
  const digest = createHash("sha256").update(`cloud.request-account\0${accountId}`).digest("base64url").slice(0, 11);
  const marked = `${withoutAccountMark(requestId)}~sa-${digest}`;
  return isUsableRequestId(marked) ? marked : null;
};
