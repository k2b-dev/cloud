import { createHmac } from "node:crypto";
import { connections, hasConnections } from "./connections";

/**
 * Whoever calls Cloud chooses `x-request-id`, so two requests of different accounts can carry the same ID. The ID that
 * an application sees in a request of a service account therefore ends with a mark of this account, and Cloud takes such
 * an ending off every ID that comes in. So an ID with the mark of an account was only ever seen in requests of this
 * account. The mark comes from the account and the sent ID together: the same call sent again keeps its ID, and two
 * requests of one account have nothing in common. It is keyed with APP_SECRET, so a reader of an ID, for example in a log,
 * cannot try out the accounts that they know. What Cloud itself stores or sends on has the ID as it was sent.
 */
export const REQUEST_ID_HEADER = "x-request-id";
/** Core tells the application it calls that Core itself made the ID for this one call. Counts only beside an invocation. */
export const REQUEST_ID_ISSUED_HEADER = "x-cloud-request-id-issued";

const USABLE = /^[\x21-\x7e]{1,200}$/;
const MARKS = /(?:~sa-[A-Za-z0-9_-]{11})+$/;

/** 1 to 200 visible ASCII characters: what Cloud passes on from one application to the next. */
export const isUsableRequestId = (value: unknown): value is string => typeof value === "string" && USABLE.test(value);

export const withoutAccountMark = (requestId: string): string => requestId.replace(MARKS, "");

/** The ID with the mark of this account. Null when the ID is not usable, has no room left for the mark, or the key is missing. */
export const withAccountMark = (requestId: string | null, accountId: string): string | null => {
  if (!isUsableRequestId(requestId)) return null;
  const secret = hasConnections() ? connections().appSecret.current : "";
  if (!secret.trim()) return null;
  const sent = withoutAccountMark(requestId);
  const digest = createHmac("sha256", secret).update(`cloud.request-account\0${accountId}\0${sent}`).digest("base64url").slice(0, 11);
  const marked = `${sent}~sa-${digest}`;
  return isUsableRequestId(marked) ? marked : null;
};
