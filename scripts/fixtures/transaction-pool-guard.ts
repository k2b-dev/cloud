/**
 * Fails a query that asks the pool for a connection while its own call chain holds a transaction of that pool.
 *
 * Such a query waits for a second connection. When every other connection waits for a lock of the open
 * transaction, or does the same, nobody can go on (#3263). With free connections the mistake stays invisible, so
 * the guard does not wait for a full pool: it follows the call chain from the transaction callback and rejects the
 * query at once, however large the pool is and however fast the machine.
 *
 * Building a fragment with the global client inside a transaction is fine, because only a started query takes a
 * connection. Work that a transaction starts and does not wait for counts too: it would run beside the transaction
 * and see none of its writes. Only the logger may do that. A pool of its own, from `createSql()`, is not covered.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { SQL } from "bun";
import { bindPlatformClients, redis, sql } from "../../packages/cloud/src/runtime/clients";

const transactions = new AsyncLocalStorage<{ open: boolean }>();
const guardedClients = new WeakSet<SQL>();

let violations: Error[] = [];

const refuseInsideTransaction = (): void => {
  if (!transactions.getStore()?.open) return;
  const violation = new Error(
    "TRANSACTION_POOL_GUARD: this query takes a second pool connection inside a transaction; run it on the transaction (tx)",
  );
  violations.push(violation);
  throw violation;
};

/** Throws the first refused query since the last call, also when the code under test caught the error and went on. */
export const expectNoSecondPoolConnection = (): void => {
  const [first] = violations;
  violations = [];
  if (first) throw first;
};

const isQuery = (value: unknown): value is SQL.Query<unknown> =>
  typeof value === "object" && value !== null && "execute" in value && "then" in value && typeof value.then === "function";

/** The logger writes beside the transaction on purpose, so an entry survives a rollback; nobody waits for it. */
const isLogEntry = (strings: unknown): boolean => Array.isArray(strings) && String(strings[0]).includes("INSERT INTO logging.entries");

/** Refuses the query when it starts, not when it is built: a fragment never starts. */
const guardQuery = (query: SQL.Query<unknown>): SQL.Query<unknown> => {
  for (const name of ["then", "catch", "finally", "execute"] as const) {
    const start: unknown = query[name];
    if (typeof start !== "function") continue;
    Object.defineProperty(query, name, {
      configurable: true,
      writable: true,
      value: (...args: unknown[]) => {
        refuseInsideTransaction();
        return Reflect.apply(start, query, args);
      },
    });
  }
  return query;
};

/** `begin` whose callback, and everything it calls, counts as inside the transaction until the callback settles. */
const guardBegin =
  (begin: unknown, client: SQL) =>
  (...args: unknown[]): unknown => {
    refuseInsideTransaction();
    const work = args.at(-1);
    if (typeof begin !== "function" || typeof work !== "function") throw new Error("TRANSACTION_POOL_GUARD: begin() needs a callback");
    const guarded = (...clients: unknown[]) => {
      const transaction = { open: true };
      return transactions.run(transaction, async () => {
        try {
          return await Reflect.apply(work, undefined, clients);
        } finally {
          transaction.open = false;
        }
      });
    };
    return Reflect.apply(begin, client, [...args.slice(0, -1), guarded]);
  };

/** The same pool behind a client that refuses a second connection inside a transaction. */
const guardTransactionPool = (pool: SQL): SQL => {
  // An ordinary callable with the native descriptors, as in `requestSqlPool`: `spyOn` does not reach through a Proxy.
  const client = Object.assign((...args: unknown[]) => {
    const result: unknown = Reflect.apply(pool, pool, args);
    return isQuery(result) && !isLogEntry(args[0]) ? guardQuery(result) : result;
  }, pool);
  Object.setPrototypeOf(client, Object.getPrototypeOf(pool));
  Object.defineProperties(client, Object.getOwnPropertyDescriptors(pool));
  const method = (name: keyof SQL, value: unknown) => Object.defineProperty(client, name, { configurable: true, writable: true, value });
  method("begin", guardBegin(pool.begin, pool));
  method("unsafe", (...args: unknown[]) => {
    const result: unknown = Reflect.apply(pool.unsafe, pool, args);
    return isQuery(result) ? guardQuery(result) : result;
  });
  method("reserve", async (options?: { signal?: AbortSignal }) => {
    refuseInsideTransaction();
    const lease = await pool.reserve(options);
    Object.defineProperty(lease, "begin", { configurable: true, writable: true, value: guardBegin(lease.begin, lease) });
    return lease;
  });
  guardedClients.add(client);
  return client;
};

/** For a test that holds a transaction as one request and lets `work` stand in for another one, on its own connection. */
export const asAnotherRequest = <T>(work: () => T): T => transactions.exit(work);

/** Whether the platform's `sql` refuses a second connection inside a transaction. */
export const hasTransactionPoolGuard = (): boolean => guardedClients.has(sql);

/** Binds the platform's `sql` to `pool` behind the guard; returns what binds the earlier client again. */
export const bindTransactionPoolGuard = (pool: SQL = sql): (() => void) => bindPlatformClients({ sql: guardTransactionPool(pool), redis });
