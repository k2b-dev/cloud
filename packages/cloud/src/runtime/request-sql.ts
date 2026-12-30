import { AsyncLocalStorage } from "node:async_hooks";
import { REQUEST_ID_HEADER, withAccountMark, withoutAccountMark } from "./request-id";

export class DatabasePoolBusyError extends Error {
  readonly code = "database_pool_busy";
  constructor() {
    super("The database connection pool is busy. Try again later.");
  }
}

/** The account that acts in a request, as `requestCaller` names it. */
export type RequestAccount = {
  kind: "person" | "service_account";
  id: string;
  /** The person whose rights apply. Null for an account with rights of its own. */
  personId: string | null;
  /** The sign-in name of that person. */
  signInName: string | null;
  /** What else a writer calls this account when it knows no person, such as the name of a service account. */
  names: readonly string[];
};

type RequestSql = {
  signal: AbortSignal;
  fail(error: DatabasePoolBusyError): void;
  renderBusy?: () => Promise<Response>;
  headers: Headers;
  account?: RequestAccount;
  /** The ID that the application sees, and that no request of another account can carry. */
  ownRequestId?: string;
  answered: boolean;
};
const requests = new AsyncLocalStorage<RequestSql>();

export const requestSql = () => requests.getStore();
/** Detach shared/process work from the caller's SQL acquire budget and disconnect. */
export const withoutRequestSql = <T>(run: () => T): T => requests.exit(run);

/**
 * Called by the sign-in as soon as it knows who acts. Outside a request it does nothing. For a service account the ID of
 * the request gets the mark of this account, unless Core made the ID for this call (`issued`): nobody else has that one.
 */
export const setRequestAccount = (account: RequestAccount, options: { issued?: boolean } = {}): void => {
  const scope = requests.getStore();
  if (!scope || scope.answered) return;
  scope.account = account;
  if (account.kind !== "service_account") return;
  const sent = scope.headers.get(REQUEST_ID_HEADER);
  const own = options.issued ? sent : withAccountMark(sent, account.id);
  scope.ownRequestId = own ?? undefined;
  if (own && own !== sent) scope.headers.set(REQUEST_ID_HEADER, own);
};

/** An ID for a request that came without a usable one. The running request keeps it as its own. */
export const mintRequestId = (): string => {
  const scope = requests.getStore();
  const id = crypto.randomUUID();
  if (scope && !scope.answered) scope.ownRequestId = id;
  return id;
};

/**
 * The account of the running request. Undefined before the sign-in, in work of the process, and as soon as the answer is
 * there: a stream or unfinished work may by then serve something else, and no account is better than a wrong one.
 */
export const requestAccount = (): RequestAccount | undefined => {
  const scope = requests.getStore();
  return scope?.answered ? undefined : scope?.account;
};

/**
 * The service account that acts in the running request, if `requestId` is the ID of exactly this request. Null for a
 * person, for another ID, outside a request, before the sign-in and as soon as the answer is there. Cloud never guesses.
 */
export const runningServiceAccount = (requestId: string | undefined): string | null => {
  const account = requestAccount();
  if (account?.kind !== "service_account" || requestId === undefined) return null;
  return requests.getStore()?.ownRequestId === requestId ? account.id : null;
};

/**
 * The ID as the caller sent it, for what Cloud keeps and sends on: events, the audit log, the history of capabilities.
 * An application may have cut the ID that it saw, so it is found in the running request by its beginning.
 */
export const sentRequestId = (requestId: string): string => {
  const seen = requests.getStore()?.headers.get(REQUEST_ID_HEADER);
  return withoutAccountMark(seen?.startsWith(requestId) ? seen : requestId).slice(0, requestId.length) || requestId;
};

/** Whether this is the ID that the running request came with, so it is passed on and not new. */
export const isRunningRequestId = (requestId: string): boolean => requests.getStore()?.headers.get(REQUEST_ID_HEADER) === requestId;

/** Registered before application dispatch; rendering must need no SQL. */
export const renderRequestPoolBusy = (render: () => Promise<Response>): void => {
  const scope = requests.getStore();
  if (scope) scope.renderBusy = render;
};

/** Includes framework routes and nested routers that handle their own errors.
 * A response body keeps its request scope: a stream's later acquisitions each
 * get a fresh bound, but its already-sent status cannot be replaced with 503.
 */
export const withRequestSql = (request: Request, handle: () => Response | Promise<Response>): Promise<Response> => {
  const waiting = new AbortController();
  let fail = (_error: DatabasePoolBusyError) => {};
  const busy = new Promise<DatabasePoolBusyError>((resolve) => {
    fail = (error) => {
      if (scope.answered) return;
      // Stop the other acquisitions waiting now; the handler still owns cleanup.
      waiting.abort(error);
      resolve(error);
    };
  });
  const scope: RequestSql = {
    signal: AbortSignal.any([request.signal, waiting.signal]),
    fail,
    headers: request.headers,
    answered: false,
  };
  const sent = request.headers.get(REQUEST_ID_HEADER);
  const unmarked = sent === null ? null : withoutAccountMark(sent);
  if (unmarked === "") request.headers.delete(REQUEST_ID_HEADER);
  else if (unmarked !== null && unmarked !== sent) request.headers.set(REQUEST_ID_HEADER, unmarked);
  return requests.run(scope, async () => {
    try {
      const result = await Promise.race([handle(), busy]);
      if (!(result instanceof DatabasePoolBusyError)) return result;
      const fallback = () =>
        Response.json({ code: result.code, message: result.message }, { status: 503, headers: { "Cache-Control": "no-store" } });
      if (request.headers.get("accept")?.includes("text/html") && scope.renderBusy) {
        // A renderer's unexpected failure must not hide the original overload.
        return await scope.renderBusy().catch(fallback);
      }
      return fallback();
    } finally {
      scope.answered = true;
    }
  });
};
