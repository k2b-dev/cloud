import { AsyncLocalStorage } from "node:async_hooks";
import type { ReservedSQL, SQL } from "bun";
import { env } from "../config/env";
import { DatabasePoolBusyError, requestSql } from "./request-sql";

/** Only acquiring is cancellable here. Once acquired, native SQL owns execution
 * and release; this does not add a statement or transaction execution timeout.
 */
const reserve = async (acquire: SQL["reserve"], timeoutMs: number, options?: { signal?: AbortSignal }): Promise<ReservedSQL> => {
  const scope = requestSql();
  if (!scope) return acquire(options);
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new DatabasePoolBusyError()), timeoutMs);
  // A disconnect cancels acquisitions already waiting at that moment. Later
  // cleanup acquisitions keep their timeout, plus any explicit caller signal.
  const signal = AbortSignal.any([
    ...(scope.signal.aborted ? [] : [scope.signal]),
    deadline.signal,
    ...(options?.signal ? [options.signal] : []),
  ]);
  try {
    return await acquire({ signal });
  } catch (error) {
    if (error === deadline.signal.reason && error instanceof DatabasePoolBusyError) scope.fail(error);
    throw error;
  } finally {
    clearTimeout(timer);
  }
};

const isQuery = (value: unknown): value is SQL.Query<unknown> =>
  typeof value === "object" &&
  value !== null &&
  "cancel" in value &&
  typeof value.cancel === "function" &&
  "then" in value &&
  typeof value.then === "function" &&
  "active" in value;

/** Keep the actual native Query/Promise, fragments, modifiers and encoding.
 * Bun's public `active` flag distinguishes execution from its native pool
 * queue. Cancelling an inactive, started query removes its waiter; cancelling
 * an active query could affect a statement, so only waiting work is cancelled.
 * There is no second pool, reservation or JavaScript admission queue here.
 */
const query = <T>(original: SQL.Query<T>, timeoutMs: number): SQL.Query<T> => {
  const then = original.then.bind(original);
  const catchError = original.catch.bind(original);
  const finallyDone = original.finally.bind(original);
  const execute = original.execute.bind(original);
  let started = false;
  const prepare = () => {
    if (started) return;
    started = true;
    const scope = requestSql();
    if (!scope || original.cancelled) return;
    const abort = () => {
      if (!original.active) original.cancel();
    };
    const timer = setTimeout(() => {
      if (!original.active) {
        // The native waiter is removed before the HTTP overload is reported.
        original.cancel();
        scope.fail(new DatabasePoolBusyError());
      }
    }, timeoutMs);
    if (!scope.signal.aborted) scope.signal.addEventListener("abort", abort, { once: true });
    const clean = () => {
      clearTimeout(timer);
      scope.signal.removeEventListener("abort", abort);
    };
    // Observe settlement without invoking Query.then(), which starts lazy SQL.
    void Promise.prototype.then.call(original, clean, clean);
  };
  original.then = (yes, no) => {
    prepare();
    return then(yes, no);
  };
  original.catch = (no) => {
    prepare();
    return catchError(no);
  };
  original.finally = (done) => {
    prepare();
    return finallyDone(done);
  };
  original.execute = () => {
    prepare();
    return execute();
  };
  return original;
};

/**
 * A transaction of a job that waits for a connection starts when somebody returns one, and then it would run as part of
 * the request that returned it. Bind its callback to the work that asked for the transaction.
 */
const bound = (args: unknown[]) => args.map((arg) => (typeof arg === "function" ? AsyncLocalStorage.bind(arg as () => unknown) : arg));

/** Retains the native API and encoding. Only operations that acquire a pool
 * connection get a request bound. Queries use Bun's own cancellable queue;
 * explicit leases and transactions reserve with a signal. Already acquired
 * leases and transaction callbacks remain native, with one owner.
 */
export const requestSqlPool = (pool: SQL): SQL => {
  const timeoutMs = env.CLOUD_DATABASE_ACQUIRE_TIMEOUT_MS;
  const acquire = pool.reserve.bind(pool);
  // Keep methods on an ordinary callable object. Bun's spyOn does not forward
  // method replacement through a Proxy, even one with no traps. Copy the native
  // descriptors and prototype, then replace only acquiring operations once.
  const client = Object.assign((...args: unknown[]) => {
    const result: unknown = Reflect.apply(pool, pool, args);
    return isQuery(result) ? query(result, timeoutMs) : result;
  }, pool);
  Object.setPrototypeOf(client, Object.getPrototypeOf(pool));
  Object.defineProperties(client, Object.getOwnPropertyDescriptors(pool));
  const withLease = async (method: string, args: unknown[]) => {
    const lease = await reserve(acquire, timeoutMs);
    try {
      return await Reflect.apply(Reflect.get(lease, method), lease, args);
    } finally {
      lease.release();
    }
  };
  const method = (name: keyof SQL, value: unknown) => Object.defineProperty(client, name, { value });
  method("reserve", (options?: { signal?: AbortSignal }) => reserve(acquire, timeoutMs, options));
  for (const name of ["unsafe", "file"] as const) {
    const native = pool[name];
    method(name, (...args: unknown[]) => {
      const result: unknown = Reflect.apply(native, pool, args);
      return isQuery(result) ? query(result, timeoutMs) : result;
    });
  }
  for (const name of [
    "begin",
    "transaction",
    "beginDistributed",
    "distributed",
    "commitDistributed",
    "rollbackDistributed",
    "notify",
  ] as const) {
    const native = pool[name];
    method(name, (...args: unknown[]) => (requestSql() ? withLease(name, bound(args)) : Reflect.apply(native, pool, bound(args))));
  }
  method("connect", async () => {
    if (!requestSql()) await pool.connect();
    else {
      const lease = await reserve(acquire, timeoutMs);
      lease.release();
    }
    return client;
  });
  return client;
};
