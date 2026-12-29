import type { SQL } from "bun";
import { getProcessSync, lazySync } from "../_internal/process-sync";
import { sql } from "../runtime/clients";
import { withoutRequestSql } from "../runtime/request-sql";
import type { logger } from "./logging";
import { MIGRATION_LOCK_WAIT_MS } from "./migration-ddl";
import { backgroundWork } from "./runtime-quiesce";

/**
 * An index built next to live writes. Queries must work without it; it only makes them faster. A UNIQUE index that a
 * transaction relies on is never one of these: the migration creates it before its first use, in its transaction
 * (`createIndexes` with `unique: true` in `./migration-ddl`).
 */
export type ConcurrentIndex = {
  /** Index name without schema; Postgres creates it in the table's schema. */
  name: string;
  /** Schema-qualified table, e.g. `ai.conversations`. */
  table: string;
  /**
   * Everything after `ON <table>`: method, columns, order and an optional partial predicate. A constant of the code,
   * never request input; it reaches SQL as written, so a `;` is refused.
   */
  definition: string;
};

/**
 * `ready`: every index was valid already. `built`: this call built at least one. `busy`: another build runs (in this
 * database, or under the lease of another replica); the next attempt continues. `failed`: logged; queries run without
 * the index until the next attempt.
 */
export type ConcurrentIndexOutcome = "ready" | "built" | "busy" | "failed";

export type ConcurrentIndexOptions = {
  log: ReturnType<typeof logger>;
  /** What the indexes are for, in the log lines ("sidebar chats", "send log search"). */
  purpose: string;
  db?: SQL;
  /** Shared resource in the platform build mutex; defaults to the table. Use an app-prefixed key, 1–96 UTF-8 bytes. */
  serializationKey?: string;
};

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;
/**
 * Shared Sync mutex options for specialized index builders; use the same serialization key and process Sync namespace.
 * The id and owner are a contract between applications and versions: Sync refuses a resource whose stored owner differs.
 * The former `cloud:concurrent-index-build` named no owner and belongs to whichever application opened it first.
 */
export const CONCURRENT_INDEX_BUILD_MUTEX_OPTIONS = {
  id: "cloud:index-build",
  owner: "cloud",
  // Long enough for a renewal every third of it; a crashed holder frees the resource after it.
  ttlMs: 60_000,
  retry: { maxAttempts: 1 },
} as const;
// A heuristic for short startup collisions: reuse one migration lock-wait interval, then double it once.
// Three attempts per index, 6 s of backoff in all; this does not cover withTableLock's entire ~40 s retry window
// or guarantee recovery. Exhaustion stays visible rather than adopting the ten-minute busy-build budget.
const TRANSIENT_RETRY_MS = [MIGRATION_LOCK_WAIT_MS, MIGRATION_LOCK_WAIT_MS * 2] as const;

/** One build per resource across every replica; defaults to the table, or an explicit shared serialization key. */
const buildLease = lazySync((sync) => sync.mutex(CONCURRENT_INDEX_BUILD_MUTEX_OPTIONS));

const qualifiedTable = (table: string) => {
  const parts = table.split(".");
  return parts.length === 2 && parts.every((part) => IDENTIFIER.test(part));
};
const validIndex = (index: ConcurrentIndex) =>
  IDENTIFIER.test(index.name) && qualifiedTable(index.table) && !index.definition.includes(";");

const transientLockError = (error: unknown): boolean => {
  if (!error || typeof error !== "object") return false;
  // Bun uses errno for SQLSTATE; other drivers use code. Never infer retryability from the error's message.
  const state = "errno" in error && typeof error.errno === "string" ? error.errno : "code" in error ? error.code : undefined;
  return state === "40P01" || state === "55P03";
};

const readIndex = async (db: SQL, index: ConcurrentIndex) => {
  const schema = index.table.split(".")[0]!;
  const qualified = `${schema}.${index.name}`;
  // `relid IS NULL`: Postgres hides the table of a build that another role runs, so any such build counts.
  const [state] = await db<{ present: boolean; valid: boolean; building: boolean }[]>`
    SELECT to_regclass(${qualified}) IS NOT NULL AS present,
      EXISTS (SELECT 1 FROM pg_catalog.pg_index WHERE indexrelid = to_regclass(${qualified})
        AND indisvalid AND indisready AND indislive) AS valid,
      EXISTS (SELECT 1 FROM pg_catalog.pg_stat_progress_create_index progress
        WHERE progress.datname = pg_catalog.current_database()
          AND (progress.relid = to_regclass(${index.table}) OR progress.relid IS NULL)) AS building`;
  return state ?? { present: false, valid: false, building: false };
};

const dropIndex = (db: SQL, index: ConcurrentIndex) =>
  db.unsafe(`DROP INDEX CONCURRENTLY IF EXISTS ${index.table.split(".")[0]}.${index.name}`).simple();

const buildIndex = async (
  db: SQL,
  index: ConcurrentIndex,
  options: ConcurrentIndexOptions,
  retryInMs?: number,
): Promise<ConcurrentIndexOutcome | "retry"> => {
  const before = await readIndex(db, index);
  if (before.valid) return "ready";
  if (before.building) return "busy";
  const startedAt = performance.now();
  try {
    // IF NOT EXISTS would keep an invalid index, such as one whose build was interrupted. Its cleanup can also
    // encounter a transient lock error, so it belongs to the same bounded attempt as the build.
    if (before.present) await dropIndex(db, index);
    await db.unsafe(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${index.name} ON ${index.table} ${index.definition}`).simple();
  } catch (error) {
    const after = await readIndex(db, index);
    if (after.valid) return "ready";
    if (after.building) return "busy";
    const transient = transientLockError(error);
    const retry = transient && retryInMs !== undefined;
    const next = retry
      ? "retrying after a transient lock error"
      : transient
        ? "transient retry budget exhausted; queries run without it until the next attempt"
        : "queries run without it until the next attempt";
    options.log.warn(`The ${options.purpose} index was not built; ${next}`, {
      index: index.name,
      error,
      ...(retry ? { retryInMs } : {}),
    });
    // Clean up before waiting: a different build may occupy this table on the next attempt, which must then
    // return busy without touching its indexes. A transient cleanup error uses the remaining retry budget too.
    if (after.present) {
      try {
        await dropIndex(db, index);
      } catch (cleanupError) {
        if (!retry || !transientLockError(cleanupError)) throw cleanupError;
        options.log.warn(`The ${options.purpose} invalid index cleanup waits for the next attempt`, {
          index: index.name,
          error: cleanupError,
          retryInMs,
        });
      }
    }
    return retry ? "retry" : "failed";
  }
  // IF NOT EXISTS skips the build when another one created the index meanwhile; it counts only once valid.
  if (!(await readIndex(db, index)).valid) return "busy";
  options.log.info(`Built the ${options.purpose} index`, { index: index.name, durationMs: Math.round(performance.now() - startedAt) });
  return "built";
};

/**
 * Builds the indexes with `CREATE INDEX CONCURRENTLY`, one table at a time across every replica (a NATS lease per
 * table by default, or `serializationKey` to serialize several tables), on a reserved connection outside any
 * transaction, so ordinary pool queries never wait behind the build's snapshot wait. A valid index is kept, an invalid
 * leftover of an interrupted build is dropped and built again, and a build that runs elsewhere is left alone. A deadlock
 * or unavailable lock gets two retries (2 s and 4 s) under the same resource lease, removing invalid indexes before
 * retrying. Other errors and exhausted retries stay failed. Never throws: a failure is logged and the next attempt continues.
 *
 * A build holds `SHARE UPDATE EXCLUSIVE` on its table for as long as it runs, so a migration of the same table never
 * takes a strong lock unconditionally: it adds a column or an index only when the catalog lacks it
 * (`addColumns`, `createIndexes` in `./migration-ddl`), or the next start of another replica waits behind the build and every
 * write of the table waits behind that start.
 *
 * A build waits for every older snapshot, so a long transaction (a nightly dump) can hold it for hours. Startup must
 * never wait for it: start it with `buildConcurrentIndexesInBackground` after the migration. Await this only from work
 * that already runs in the background, such as a sweep that skips while its index is missing.
 *
 * Without a bound process sync (one process, as in tests and one-off scripts) it builds without the lease; the check for
 * a running build still leaves another build alone.
 */
export const ensureConcurrentIndexes = async (
  indexes: readonly ConcurrentIndex[],
  options: ConcurrentIndexOptions,
): Promise<ConcurrentIndexOutcome> => {
  try {
    if (options.serializationKey !== undefined) {
      // Same name budget as @k2b/sync mutex resources, including without a bound Sync instance.
      const key = options.serializationKey;
      if (typeof key !== "string" || key.length === 0 || new TextEncoder().encode(key).length > 96) {
        throw new Error("Invalid index serializationKey: expected 1–96 UTF-8 bytes");
      }
    }
    for (const index of indexes) {
      if (!validIndex(index)) throw new Error(`Invalid index name, table or definition: ${index.name} ON ${index.table}`);
    }
    const db = options.db ?? sql;
    const states = await Promise.all(indexes.map((index) => readIndex(db, index)));
    if (states.every((state) => state.valid)) return "ready";
    let outcome: ConcurrentIndexOutcome = "ready";
    for (const table of new Set(indexes.map((index) => index.table))) {
      const built = await buildTable(
        db,
        indexes.filter((index) => index.table === table),
        options,
      );
      if (built === "busy" || built === "failed") return built;
      if (built === "built") outcome = "built";
    }
    return outcome;
  } catch (error) {
    options.log.warn(`The ${options.purpose} indexes are unavailable; queries run without them until the next attempt`, {
      error,
    });
    return "failed";
  }
};

const bound = () => {
  try {
    getProcessSync();
    return true;
  } catch {
    return false;
  }
};

const buildTable = async (
  db: SQL,
  indexes: readonly ConcurrentIndex[],
  options: ConcurrentIndexOptions,
): Promise<ConcurrentIndexOutcome> => {
  const lease = bound() ? buildLease() : null;
  const held = lease ? await lease.acquire({ resource: options.serializationKey ?? indexes[0]!.table }) : null;
  if (lease && !held) return "busy";
  const renewal =
    // runtime-timer: renews the build lease while one statement runs; cleared when it ends.
    lease && held ? setInterval(() => void lease.extend(held).catch(() => false), CONCURRENT_INDEX_BUILD_MUTEX_OPTIONS.ttlMs / 3) : null;
  renewal?.unref();
  try {
    let outcome: ConcurrentIndexOutcome = "ready";
    for (const index of indexes) {
      const attempt = async (retryInMs?: number) => {
        // Reserve only for DDL: a paused retry must leave even a one-connection pool available for resume work.
        // Bun may pipeline ordinary pool queries behind long DDL; a reservation keeps them out of that wait.
        const build = await db.reserve();
        try {
          return await buildIndex(build, index, options, retryInMs);
        } finally {
          build.release();
        }
      };
      let built = await attempt(TRANSIENT_RETRY_MS[0]);
      for (const [retry, wait] of TRANSIENT_RETRY_MS.entries()) {
        if (built !== "retry") break;
        await pause(wait);
        await untilResumed();
        // Maintenance can outlast the lease, and interval renewals may have failed while it was paused.
        // A stale holder must never drop or rebuild an index after another replica acquired this table.
        if (lease && held && !(await lease.extend(held).catch(() => false))) return "busy";
        built = await attempt(TRANSIENT_RETRY_MS[retry + 1]);
      }
      if (built === "busy" || built === "failed" || built === "retry") return built === "retry" ? "failed" : built;
      if (built === "built") outcome = "built";
    }
    return outcome;
  } finally {
    if (renewal) clearInterval(renewal);
    if (lease && held) await lease.release(held).catch(() => false);
  }
};

/** The background builds of this process, by database and by index set. */
const running = new Map<SQL, Map<string, { tables: ReadonlySet<string>; build: Promise<ConcurrentIndexOutcome> }>>();

/**
 * After `busy` (another build runs here or under another replica's lease), a background build tries again five times
 * over about ten minutes. Then it stops until the next start; a `failed` build is logged and not retried.
 */
const BUSY_RETRY_MS = [30_000, 60_000, 120_000, 180_000, 240_000] as const;
const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    // A pause between bounded attempts, not a loop of its own; it never keeps the process alive.
    setTimeout(resolve, ms).unref();
  });

/** Resolves at once, or once maintenance stage „Ruhe“ ends: a background build starts nothing while the Cloud is quiet. */
const untilResumed = (): Promise<void> =>
  backgroundWork.paused()
    ? new Promise((resolve) => {
        const stop = backgroundWork.onChange((paused) => {
          if (paused) return;
          stop();
          resolve();
        });
      })
    : Promise.resolve();

/**
 * Starts `ensureConcurrentIndexes` without waiting for it: the caller (a migration, an app's setup) returns at once and
 * queries run without the indexes until they are valid. A busy build is retried (`BUSY_RETRY_MS`), and no attempt starts
 * while the Cloud is in maintenance stage „Ruhe“. Startup never awaits the returned promise.
 *
 * A second call for the same indexes in the same database, while this process still builds them (a second migration in
 * one process, as in tests), returns the running build. A build of its own would find the first one running, count as
 * busy and start its next attempt minutes later, at a time nobody chose, under whatever DDL runs then (#4871). For the
 * same reason a call for other indexes of a table starts once the earlier builds of this process at that table ended.
 */
export const buildConcurrentIndexesInBackground = (
  indexes: readonly ConcurrentIndex[],
  options: ConcurrentIndexOptions,
): Promise<ConcurrentIndexOutcome> => {
  const db = options.db ?? sql;
  const key = JSON.stringify([options.serializationKey ?? null, indexes.map((index) => [index.table, index.name])]);
  const builds: NonNullable<ReturnType<typeof running.get>> = running.get(db) ?? new Map();
  const pending = builds.get(key);
  if (pending) return pending.build;
  const tables = new Set(indexes.map((index) => index.table));
  const earlier = [...builds.values()].filter((other) => !other.tables.isDisjointFrom(tables)).map((other) => other.build);
  const build = withoutRequestSql(async () => {
    await Promise.allSettled(earlier);
    await untilResumed();
    let outcome = await ensureConcurrentIndexes(indexes, options);
    for (const wait of BUSY_RETRY_MS) {
      if (outcome !== "busy") return outcome;
      await pause(wait);
      await untilResumed();
      outcome = await ensureConcurrentIndexes(indexes, options);
    }
    if (outcome === "busy") options.log.info(`The ${options.purpose} indexes are still being built elsewhere; the next start continues`);
    return outcome;
  });
  builds.set(key, { tables, build });
  running.set(db, builds);
  void build.finally(() => {
    builds.delete(key);
    if (builds.size === 0) running.delete(db);
  });
  return build;
};

/**
 * Waits for the background builds this process started, at most `deadlineMs`. Only for a process that migrates and
 * then closes its database connections (the integration template builder, a test's teardown, one-off scripts); a
 * running app never waits for its builds. True when none is left.
 */
export const settleBackgroundIndexBuilds = async (deadlineMs = 60_000): Promise<boolean> => {
  const end = Date.now() + deadlineMs;
  while (running.size > 0) {
    const left = end - Date.now();
    if (left <= 0) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([...running.values()].flatMap((builds) => [...builds.values()].map((entry) => entry.build))),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, left);
      }),
    ]);
    clearTimeout(timer);
  }
  return true;
};
