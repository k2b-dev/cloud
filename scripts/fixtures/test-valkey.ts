/**
 * A Valkey database of its own for each test process.
 *
 * Every test process of a run shares one Valkey, while each test file binds a database of its own. Without this, the
 * platform's caches would share their keys across those databases: a file read settings another file had cached from
 * its own database, and a cache entry that expired mid-test changed a pinned statement count (#4629). Each process
 * that loads the test gate therefore takes the next of the server's numbered databases, empty, and every client of the
 * process uses it: the platform's (`REDIS_URL`, `VALKEY_URL`) and a test's own `RedisClient(requireInfraUrl("valkey"))`.
 * A process started by a test inherits its parent's database through `CLOUD_TEST_VALKEY_DB`, so a server a test
 * starts sees the test's keys.
 *
 * Database 0 holds only the counter; a run of more processes at once than the server has databases shares them again,
 * as all processes did before.
 */
import { RedisClient } from "bun";

/** The variable that carries a process's database to the processes it starts. */
export const VALKEY_DB_ENV = "CLOUD_TEST_VALKEY_DB";
const COUNTER = "cloud:test:valkey-database";

/** The URL of one numbered database on the server of `base` (a URL without an index). */
export const valkeyDatabaseUrl = (base: string, index: number): string => {
  const url = new URL(base);
  url.pathname = `/${index}`;
  return url.toString();
};

/**
 * Takes the next numbered database of the server and empties it; database 0 stays the counter's. Returns undefined
 * when the server has no second database, so the caller keeps the shared one.
 */
export const claimValkeyDatabase = async (base: string): Promise<number | undefined> => {
  const counter = new RedisClient(valkeyDatabaseUrl(base, 0), { autoReconnect: false });
  try {
    // A server that refuses CONFIG keeps the shared database, as before.
    const reply = (await counter.send("CONFIG", ["GET", "databases"]).catch(() => null)) as unknown;
    const databases = Number(Array.isArray(reply) ? reply[1] : (reply as Record<string, string> | null)?.databases);
    if (!Number.isInteger(databases) || databases < 2) return undefined;
    const index = (((await counter.incr(COUNTER)) - 1) % (databases - 1)) + 1;
    const own = new RedisClient(valkeyDatabaseUrl(base, index), { autoReconnect: false });
    try {
      await own.send("FLUSHDB", []);
    } finally {
      own.close();
    }
    return index;
  } finally {
    counter.close();
  }
};

/**
 * The URL this process uses for Valkey: its parent's database when it has one, otherwise a database claimed now. The
 * runtime variables are set to it, so the platform's clients connect there.
 */
export const isolateValkey = async (base: string, env: Record<string, string | undefined>, runtime: readonly string[]): Promise<string> => {
  const inherited = Number(env[VALKEY_DB_ENV]);
  const index = Number.isInteger(inherited) && inherited > 0 ? inherited : await claimValkeyDatabase(base);
  if (index === undefined) return base;
  const url = valkeyDatabaseUrl(base, index);
  env[VALKEY_DB_ENV] = String(index);
  for (const key of runtime) env[key] = url;
  return url;
};
