import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { createSync } from "@k2b/sync";
import { SQL } from "bun";
import { connectTestNats, databaseSuite, natsSuite, testSyncNamespace, useFreshDatabase } from "../../../../scripts/fixtures/test-infra";
import { bindProcessSync, unbindProcessSync } from "../_internal/process-sync";
import { sql } from "../runtime/clients";
import {
  buildConcurrentIndexesInBackground,
  CONCURRENT_INDEX_BUILD_MUTEX_OPTIONS,
  ensureConcurrentIndexes,
  settleBackgroundIndexBuilds,
} from "./concurrent-index";
import { logger } from "./logging";
import { MIGRATION_LOCK_WAIT_MS } from "./migration-ddl";
import { backgroundWork, processQuiesce } from "./runtime-quiesce";

const index = { name: "repair_idx", table: "index_retry.items", definition: "(index_retry.index_value(id))" };
// The private schema intentionally has no platform logging tables; the warning is spied below.
const testLogger = () => ({ ...logger("index-retry-test"), info: () => undefined });

databaseSuite()("transient concurrent index failures", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  beforeAll(async () => {
    database = await useFreshDatabase("index_retry");
    await sql`CREATE SCHEMA index_retry`.simple();
    await sql`CREATE TABLE index_retry.items(id int PRIMARY KEY)`.simple();
    await sql`INSERT INTO index_retry.items VALUES (1)`;
    await sql`CREATE TABLE index_retry.failure(state text, attempts int)`.simple();
    await sql`INSERT INTO index_retry.failure VALUES ('40P01', 1)`;
    await sql`CREATE SEQUENCE index_retry.attempts`.simple();
    // A real PostgreSQL error during the concurrent scan leaves an invalid index behind. The sequence survives
    // the failed statement, so it counts failed attempts without a test-only hook in the builder.
    await sql`CREATE FUNCTION index_retry.index_value(value int) RETURNS int LANGUAGE plpgsql IMMUTABLE AS $$
      DECLARE failure record; attempt bigint;
      BEGIN
        attempt := nextval('index_retry.attempts');
        SELECT * INTO failure FROM index_retry.failure;
        IF attempt <= failure.attempts THEN
          RAISE EXCEPTION 'injected index scan failure' USING ERRCODE = failure.state;
        END IF;
        RETURN value;
      END
    $$`.simple();
  });
  beforeEach(async () => {
    await sql`DROP INDEX IF EXISTS index_retry.repair_idx`.simple();
    await sql`ALTER SEQUENCE index_retry.attempts RESTART WITH 1`.simple();
  });
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await sql.close();
    await database?.drop();
  }, 60_000);

  const valid = async () => {
    const [row] = await sql<{ valid: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_index
      WHERE indexrelid=to_regclass('index_retry.repair_idx') AND indisvalid AND indisready AND indislive) AS valid`;
    return row?.valid;
  };
  const attempts = async () => (await sql<{ n: number }[]>`SELECT last_value::int AS n FROM index_retry.attempts`)[0]!.n;

  test.each(["40P01", "55P03"])(
    "retries %s and replaces its invalid index with a valid one",
    async (state) => {
      await sql`UPDATE index_retry.failure SET state=${state}, attempts=1`;
      const log = testLogger();
      const warn = spyOn(log, "warn").mockImplementation(() => {});
      try {
        expect(await buildConcurrentIndexesInBackground([index], { log, purpose: "retry test" })).toBe("built");
        expect(await valid()).toBe(true);
        const delays = warn.mock.calls.flatMap(([, metadata]) => (typeof metadata?.retryInMs === "number" ? [metadata.retryInMs] : []));
        expect(delays).toEqual([MIGRATION_LOCK_WAIT_MS]);
        expect(await attempts()).toBeGreaterThan(1);
      } finally {
        warn.mockRestore();
      }
    },
    30_000,
  );

  test("a transient error while cleaning an invalid index uses the same retry budget", async () => {
    await sql`UPDATE index_retry.failure SET state='40P01', attempts=1`;
    await sql`CREATE SEQUENCE index_retry.cleanup_attempts`.simple();
    await sql`CREATE FUNCTION index_retry.fail_cleanup_once() RETURNS event_trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF nextval('index_retry.cleanup_attempts') = 1 THEN
          RAISE EXCEPTION 'injected cleanup lock failure' USING ERRCODE = '55P03';
        END IF;
      END
    $$`.simple();
    await sql`CREATE EVENT TRIGGER index_retry_cleanup ON ddl_command_start WHEN TAG IN ('DROP INDEX')
      EXECUTE FUNCTION index_retry.fail_cleanup_once()`.simple();
    const log = testLogger();
    const warn = spyOn(log, "warn").mockImplementation(() => {});
    try {
      expect(await buildConcurrentIndexesInBackground([index], { log, purpose: "cleanup retry" })).toBe("built");
      expect(await valid()).toBe(true);
      const delays = warn.mock.calls.flatMap(([, metadata]) => (typeof metadata?.retryInMs === "number" ? [metadata.retryInMs] : []));
      // The failed scan's immediate cleanup fails too; both share the first attempt's single backoff.
      expect(delays).toEqual([MIGRATION_LOCK_WAIT_MS, MIGRATION_LOCK_WAIT_MS]);
    } finally {
      warn.mockRestore();
      await sql`DROP EVENT TRIGGER index_retry_cleanup`.simple();
    }
  }, 30_000);

  test("a paused retry leaves a one-connection pool free for work needed to resume", async () => {
    await sql`UPDATE index_retry.failure SET state='40P01', attempts=1`;
    const db = new SQL(database.url, { max: 1 });
    const log = testLogger();
    const quiet = Promise.withResolvers<void>();
    const waiting = Promise.withResolvers<void>();
    const onChange = backgroundWork.onChange;
    const subscribe = spyOn(backgroundWork, "onChange").mockImplementation((listener) => {
      waiting.resolve();
      return onChange(listener);
    });
    // Pause synchronously at the failure, before the backoff starts; no assumption about quiesce taking <2 s.
    const warn = spyOn(log, "warn").mockImplementation(() => {
      void processQuiesce.quiesce().then(() => quiet.resolve(), quiet.reject);
    });
    const build = buildConcurrentIndexesInBackground([index], { db, log, purpose: "paused retry" });
    try {
      await quiet.promise;
      await waiting.promise;
      const available = await Promise.race([
        db`SELECT 1`.then(() => true),
        // fixed wait: a deadline to detect a pool held by the retry while resume itself needs that connection.
        Bun.sleep(MIGRATION_LOCK_WAIT_MS).then(() => false),
      ]);
      expect(available).toBe(true);
      expect(await valid()).toBe(false);
      // Cleanup must finish before the pause: the next attempt might find another build and return busy.
      const [remaining] = await sql<{ index: string | null }[]>`SELECT to_regclass('index_retry.repair_idx') AS index`;
      expect(remaining?.index).toBeNull();
      await processQuiesce.resume();
      expect(await build).toBe("built");
      expect(await valid()).toBe(true);
    } finally {
      if (processQuiesce.quiesced) await processQuiesce.resume();
      await build;
      warn.mockRestore();
      subscribe.mockRestore();
      await db.close();
    }
  }, 30_000);

  natsSuite()("shared build lock", () => {
    test("two applications open the same lock, and one build excludes the other", async () => {
      const connection = await connectTestNats();
      const namespace = testSyncNamespace("index-lock");
      const [first, second] = ["first-app", "second-app"].map((application) =>
        createSync({ connection, namespace, application, defaults: { replicas: 1 } }),
      );
      try {
        // Without a named owner, Sync gives the lock to the first application and refuses the second one.
        const [held, waiting] = [first!.mutex(CONCURRENT_INDEX_BUILD_MUTEX_OPTIONS), second!.mutex(CONCURRENT_INDEX_BUILD_MUTEX_OPTIONS)];
        await held.ready();
        await waiting.ready();
        const lease = await held.acquire({ resource: "index_retry.items" });
        expect(lease).not.toBeNull();
        expect(await waiting.acquire({ resource: "index_retry.items" })).toBeNull();
        await held.release(lease!);
        const next = await waiting.acquire({ resource: "index_retry.items" });
        expect(next).not.toBeNull();
        await waiting.release(next!);
      } finally {
        await first!.drain();
        await second!.drain();
        await connection.drain();
      }
    });
  });

  natsSuite()("lease after maintenance", () => {
    test("a retry that lost its lease returns busy without touching the index", async () => {
      await sql`UPDATE index_retry.failure SET state='40P01', attempts=1`;
      const connection = await connectTestNats();
      const sync = createSync({
        connection,
        namespace: testSyncNamespace("index-retry"),
        application: "index-retry-test",
        defaults: { replicas: 1 },
      });
      const lease = sync.mutex(CONCURRENT_INDEX_BUILD_MUTEX_OPTIONS);
      const mutex = spyOn(sync, "mutex").mockReturnValue(lease);
      const extend = spyOn(lease, "extend").mockResolvedValue(false);
      bindProcessSync(sync);
      const log = testLogger();
      const waiting = Promise.withResolvers<void>();
      const onChange = backgroundWork.onChange;
      const subscribe = spyOn(backgroundWork, "onChange").mockImplementation((listener) => {
        waiting.resolve();
        return onChange(listener);
      });
      const quiet = Promise.withResolvers<void>();
      const warn = spyOn(log, "warn").mockImplementation(() => {
        void processQuiesce.quiesce().then(() => quiet.resolve(), quiet.reject);
      });
      const build = ensureConcurrentIndexes([index], { log, purpose: "lost lease" });
      try {
        await quiet.promise;
        await waiting.promise;
        await processQuiesce.resume();
        expect(await build).toBe("busy");
        expect(extend).toHaveBeenCalled();
        expect(await attempts()).toBe(1);
        expect(await valid()).toBe(false);
      } finally {
        if (processQuiesce.quiesced) await processQuiesce.resume();
        await build;
        warn.mockRestore();
        subscribe.mockRestore();
        extend.mockRestore();
        mutex.mockRestore();
        unbindProcessSync();
        await sync.drain();
        await connection.drain();
      }
    }, 30_000);
  });

  test("persistent deadlocks stop after three attempts and leave no invalid index or pending retry", async () => {
    await sql`UPDATE index_retry.failure SET state='40P01', attempts=3`;
    const log = testLogger();
    const warn = spyOn(log, "warn").mockImplementation(() => {});
    try {
      expect(await buildConcurrentIndexesInBackground([index], { log, purpose: "retry limit" })).toBe("failed");
      expect(await attempts()).toBe(3);
      const delays = warn.mock.calls.flatMap(([, metadata]) => (typeof metadata?.retryInMs === "number" ? [metadata.retryInMs] : []));
      expect(delays).toEqual([MIGRATION_LOCK_WAIT_MS, MIGRATION_LOCK_WAIT_MS * 2]);
      expect(warn.mock.calls.some(([message]) => message.includes("retry budget exhausted"))).toBe(true);
      const [remaining] = await sql<{ index: string | null }[]>`SELECT to_regclass('index_retry.repair_idx') AS index`;
      expect(remaining?.index).toBeNull();
      expect(await settleBackgroundIndexBuilds(0)).toBe(true);
    } finally {
      warn.mockRestore();
    }
    // A later explicit request gets its own bounded attempt; the stopped build has no stray timer left.
    await sql`UPDATE index_retry.failure SET attempts=0`;
    expect(await buildConcurrentIndexesInBackground([index], { log, purpose: "later request" })).toBe("built");
    expect(await valid()).toBe(true);
    // Two backoffs take 6 s before SQL work; use the integration runner's existing 30 s budget.
  }, 30_000);

  test("a permanent PostgreSQL error stays failed without a retry", async () => {
    await sql`UPDATE index_retry.failure SET state='22012', attempts=3`;
    const log = testLogger();
    const warn = spyOn(log, "warn").mockImplementation(() => {});
    try {
      expect(await buildConcurrentIndexesInBackground([index], { log, purpose: "permanent error" })).toBe("failed");
      expect(await attempts()).toBe(1);
      expect(await valid()).toBe(false);
      expect(warn.mock.calls.some(([, metadata]) => typeof metadata?.retryInMs === "number")).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });
});
