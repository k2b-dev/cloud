/**
 * A Valkey database of its own for each test process.
 *
 * Every test process of a run shares one Valkey, while each test file binds a database of its own. Without this, the
 * platform's caches would share their keys across those databases: a file read settings another file had cached from
 * its own database, and a cache entry that expired mid-test changed a pinned statement count (#4629). Each process
 * that loads the test gate therefore leases one of the server's numbered databases, empties it, and every client of the
 * process uses it: the platform's (`REDIS_URL`, `VALKEY_URL`) and a test's own `RedisClient(requireInfraUrl("valkey"))`.
 * A process started by a test inherits its parent's database through `CLOUD_TEST_VALKEY_DB`, so a server a test
 * starts sees the test's keys.
 *
 * A lease is a key in database 0 (`SET … NX PX`), renewed while the process lives and deleted when it ends; a crashed
 * process frees its database when the lease runs out. A database is emptied only right after its lease was taken, so
 * no process ever empties a database another living process uses. When every numbered database is leased (more
 * processes at once than the server has databases), the process keeps the shared database 0 and empties nothing, as
 * all processes shared it before.
 */
import { RedisClient } from "bun";

/** The variable that carries a process's database to the processes it starts. */
export const VALKEY_DB_ENV = "CLOUD_TEST_VALKEY_DB";
const LEASE = (index: number) => `cloud:test:valkey-lease:${index}`;
const LEASE_MS = 30_000;
// Renews only the lease this holder still owns; a lease another process took after expiry stays untouched.
const RENEW = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) else return 0 end";
const RELEASE = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";

/** The URL of one numbered database on the server of `base` (a URL without an index). */
export const valkeyDatabaseUrl = (base: string, index: number): string => {
  const url = new URL(base);
  url.pathname = `/${index}`;
  return url.toString();
};

/** A leased database: its index and the way to give it back. */
export type ValkeyLease = { index: number; release: () => Promise<void> };

/** Runs one command on a short-lived connection to database 0 of the server. */
const onLeases = async <T>(base: string, run: (client: RedisClient) => Promise<T>): Promise<T> => {
  const client = new RedisClient(valkeyDatabaseUrl(base, 0), { autoReconnect: false });
  try {
    return await run(client);
  } finally {
    client.close();
  }
};

/**
 * Leases the first free numbered database of the server, empties it and keeps the lease alive until `release()`.
 * Returns undefined when the server has no second database or every numbered database is leased; the caller then
 * keeps the shared one and must not empty it.
 */
export const leaseValkeyDatabase = async (base: string): Promise<ValkeyLease | undefined> => {
  const token = `${process.pid}:${crypto.randomUUID()}`;
  const index = await onLeases(base, async (client) => {
    // A server that refuses CONFIG keeps the shared database, as before.
    const reply = (await client.send("CONFIG", ["GET", "databases"]).catch(() => null)) as unknown;
    const databases = Number(Array.isArray(reply) ? reply[1] : (reply as Record<string, string> | null)?.databases);
    if (!Number.isInteger(databases) || databases < 2) return undefined;
    for (let candidate = 1; candidate < databases; candidate++) {
      if ((await client.send("SET", [LEASE(candidate), token, "NX", "PX", String(LEASE_MS)])) === "OK") return candidate;
    }
    return undefined;
  });
  if (index === undefined) return undefined;
  const own = new RedisClient(valkeyDatabaseUrl(base, index), { autoReconnect: false });
  try {
    await own.send("FLUSHDB", []);
  } finally {
    own.close();
  }
  const renew = setInterval(() => {
    void onLeases(base, (client) => client.send("EVAL", [RENEW, "1", LEASE(index), token, String(LEASE_MS)])).catch(() => {});
  }, LEASE_MS / 3);
  renew.unref();
  let released = false;
  return {
    index,
    release: async () => {
      if (released) return;
      released = true;
      clearInterval(renew);
      await onLeases(base, (client) => client.send("EVAL", [RELEASE, "1", LEASE(index), token])).catch(() => {});
    },
  };
};

/**
 * The URL this process uses for Valkey: its parent's database when it has one, otherwise a database leased now and
 * given back when the process ends. The runtime variables are set to it, so the platform's clients connect there.
 */
export const isolateValkey = async (
  base: string,
  env: Record<string, string | undefined>,
  runtime: readonly string[],
): Promise<{ url: string; release: () => Promise<void> }> => {
  const inherited = Number(env[VALKEY_DB_ENV]);
  const lease = Number.isInteger(inherited) && inherited > 0 ? undefined : await leaseValkeyDatabase(base);
  const index = lease?.index ?? (Number.isInteger(inherited) && inherited > 0 ? inherited : undefined);
  const release = lease?.release ?? (async () => {});
  // A script outside bun test gives its database back when its event loop ends; one that crashes frees it when the
  // lease runs out. Under bun test the gate's `afterAll` gives it back.
  if (lease) process.once("beforeExit", () => void release());
  if (index === undefined) return { url: base, release };
  const url = valkeyDatabaseUrl(base, index);
  env[VALKEY_DB_ENV] = String(index);
  for (const key of runtime) env[key] = url;
  return { url, release };
};
