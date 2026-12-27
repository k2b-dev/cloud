import { AsyncLocalStorage } from "node:async_hooks";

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
  account?: RequestAccount;
  answered: boolean;
};
const requests = new AsyncLocalStorage<RequestSql>();

export const requestSql = () => requests.getStore();
/** Detach shared/process work from the caller's SQL acquire budget and disconnect. */
export const withoutRequestSql = <T>(run: () => T): T => requests.exit(run);

/** Called by the sign-in as soon as it knows who acts. Outside a request it does nothing. */
export const setRequestAccount = (account: RequestAccount): void => {
  const scope = requests.getStore();
  if (scope && !scope.answered) scope.account = account;
};

/**
 * The account of the running request. Undefined before the sign-in, in work of the process, and as soon as the answer is
 * there: a stream or unfinished work may by then serve something else, and no account is better than a wrong one.
 */
export const requestAccount = (): RequestAccount | undefined => {
  const scope = requests.getStore();
  return scope?.answered ? undefined : scope?.account;
};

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
  const scope: RequestSql = { signal: AbortSignal.any([request.signal, waiting.signal]), fail, answered: false };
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
