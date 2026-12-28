import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { migrate } from "../../../../../apps/cloud/services/core/src/migrate/core/logging";
import { databaseSuite, useFreshDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { SYNC_SLOW_AFTER_MS, trace } from "./trace";
import { TRACE_STORAGE_COLUMNS } from "./trace-retention";

const suite = databaseSuite();
const at = new Date("2026-11-02T12:00:00Z");
type StoredTable = keyof typeof TRACE_STORAGE_COLUMNS;

/** The size of matching rows, from the columns the database knows. */
const storedBytes = async (table: StoredTable, where: string): Promise<number> => {
  const columns = await sql<Array<{ name: string }>>`SELECT column_name AS name FROM information_schema.columns
    WHERE table_schema = 'logging' AND table_name = ${table}`;
  const [row] = await sql.unsafe<Array<{ bytes: string }>>(
    `SELECT COALESCE(SUM(24 + ${columns
      .map(({ name }) => `COALESCE(pg_column_size(${name}), 0)`)
      .join(" + ")}), 0)::text AS bytes FROM logging.${table} WHERE ${where}`,
  );
  return Number(row!.bytes);
};

/** A signal that aborts when the cleanup looks at it for the `checks`th time. */
const abortAtCheck = (checks: number, reason: Error) => {
  const controller = new AbortController();
  const { signal } = controller;
  const check = signal.throwIfAborted.bind(signal);
  const seen = spyOn(signal, "throwIfAborted").mockImplementation(() => {
    if (seen.mock.calls.length === checks) controller.abort(reason);
    check();
  });
  return { signal, seen };
};

suite("trace retention after upgrading a large success history", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  beforeAll(async () => {
    database = await useFreshDatabase("trace_retention");
    await migrate();
    // The database must not work on these tables by itself: what it reads in them then, such as large values, counts
    // as read by whatever a test is just doing.
    for (const table of Object.keys(TRACE_STORAGE_COLUMNS)) {
      await sql.unsafe(`ALTER TABLE logging.${table} SET (autovacuum_enabled = false, toast.autovacuum_enabled = false)`);
    }
  });
  afterAll(async () => {
    await database?.drop();
  });

  test("size pressure removes newer routine successes before older problems and minute counts", async () => {
    const source = "upgrade";
    const failed = await trace.complete({ source, name: "failure", status: "error", startedAt: at, endedAt: at });
    const recovered = await trace.complete({ source, name: "recovered", startedAt: at, endedAt: at });
    await trace.record({ context: recovered, event: "sync.retry", severity: "warn" });
    const slow = await trace.complete({ source, name: "slow", startedAt: at, endedAt: new Date(at.getTime() + SYNC_SLOW_AFTER_MS) });
    const routine = await trace.complete({ source, name: "routine", startedAt: at, endedAt: new Date(at.getTime() + 1) });
    const active = await trace.start({ source, name: "active", startedAt: at });
    await sql`INSERT INTO logging.run_minutes VALUES (${at}, ${at}, ${source}, 'test', 'job', 'routine', 1000, 1000, 1, ARRAY[1000]::bigint[])`;
    const maxBytes =
      (await storedBytes("trace_spans", "source = 'upgrade' AND name <> 'routine'")) +
      (await storedBytes("trace_events", "TRUE")) +
      (await storedBytes("run_minutes", "source = 'upgrade'"));
    expect(await trace.cleanup({ source, days: 365_000, maxBytes })).toBe(1);
    expect(await trace.getSpan(routine)).toBeNull();
    for (const kept of [failed, recovered, slow, active]) expect(await trace.getSpan(kept)).not.toBeNull();
    expect(await sql`SELECT 1 FROM logging.run_minutes WHERE source = ${source}`).toHaveLength(1);
  });

  test("problems are bounded too after the routine successes are gone", async () => {
    const source = "problem-budget";
    const failed = await trace.complete({ source, name: "failure", status: "error", startedAt: at, endedAt: at });
    const routine = await trace.complete({ source, name: "routine", startedAt: at, endedAt: at });
    const active = await trace.start({ source, name: "active", startedAt: at });
    const maxBytes = await storedBytes("trace_spans", `trace_id = '${active.traceId}'`);
    expect(await trace.cleanup({ source, days: 365_000, maxBytes })).toBe(2);
    expect(await trace.getSpan(failed)).toBeNull();
    expect(await trace.getSpan(routine)).toBeNull();
    expect(await trace.getSpan(active)).not.toBeNull();
  });

  test("payload accounting scans bounded physical ranges instead of random primary keys", async () => {
    await sql`INSERT INTO logging.trace_spans (trace_id, span_id, name, source)
      SELECT md5('count-' || i::text), 'span', 'active', 'count-pages' FROM generate_series(1, 10001) i`;
    await sql`INSERT INTO logging.trace_events (trace_id, span_id, name)
      SELECT md5('count-1'), 'span', 'detail' FROM generate_series(1, 10001)`;
    const complete = abortAtCheck(Number.POSITIVE_INFINITY, new Error("never"));
    expect(await trace.cleanup({ source: "count-pages", days: 365_000, maxBytes: 2 ** 40, signal: complete.signal })).toBe(0);
    // Physical ranges are sized from the minimum tuple size, not UUID order.
    // These wider rows require more pages than the former keyset scan.
    expect(complete.seen.mock.calls.length).toBeGreaterThan(9);
    const [layout] = await sql<Array<{ blocks: number }>>`
      SELECT floor(10000 * 28 / current_setting('block_size')::int)::int AS blocks`;
    const [plan] = await sql`EXPLAIN (FORMAT JSON)
      SELECT COALESCE(SUM(pg_column_size(ROW(s.*))), 0)::text AS bytes FROM logging.trace_spans s
      WHERE s.ctid >= '(0,0)'::tid AND s.ctid < ${`(${layout!.blocks},0)`}::tid AND source = 'count-pages'`;
    const explanation = JSON.stringify(plan);
    expect(explanation).toContain('"Node Type":"Tid Range Scan"');
    expect(explanation).not.toContain('"Node Type":"Sort"');
    expect(explanation).not.toContain('"Node Type":"Index Scan"');
    const stopped = abortAtCheck(6, new Error("stop counting"));
    await expect(trace.cleanup({ source: "count-pages", days: 365_000, maxBytes: 2 ** 40, signal: stopped.signal })).rejects.toThrow(
      "stop counting",
    );
    expect(stopped.seen).toHaveBeenCalledTimes(6);
    // Exact payload accounting across ranges still notices a one-byte excess.
    const diagnostic = await trace.complete({ source: "count-pages", name: "failure", status: "error", startedAt: at, endedAt: at });
    const payload =
      (await storedBytes("trace_spans", "source = 'count-pages'")) + (await storedBytes("trace_events", "trace_id = md5('count-1')"));
    expect(await trace.cleanup({ source: "count-pages", days: 365_000, maxBytes: payload - 1 })).toBe(1);
    expect(await trace.getSpan(diagnostic)).toBeNull();
  });

  test("the events of a span are read through their index, also when nearly all events belong to one span", async () => {
    const source = "skewed";
    await trace.complete({ source: "skew-owner", name: "noisy", startedAt: at, endedAt: at });
    await sql`INSERT INTO logging.trace_events (trace_id, span_id, name)
      SELECT trace_id, span_id, 'detail' FROM logging.trace_spans, generate_series(1, 2000) WHERE source = 'skew-owner'`;
    await sql`INSERT INTO logging.trace_spans (trace_id, span_id, name, source, status, started_at, ended_at, duration_ms)
      SELECT md5('skewed-' || i), 'span', 'routine', ${source}, 'ok', now(), now(), 1 FROM generate_series(1, 500) i`;
    await sql`ANALYZE logging.trace_spans, logging.trace_events`;
    const scans = async () => {
      // Every pooled connection reports what it has read, not only the one that answers below.
      await Promise.all(Array.from({ length: 40 }, () => sql`SELECT pg_stat_force_next_flush(), pg_sleep(0.05)`));
      const [row] = await sql<Array<{ count: number }>>`
        SELECT seq_scan::int AS count FROM pg_stat_all_tables WHERE relid = 'logging.trace_events'::regclass`;
      return row!.count;
    };
    const before = await scans();
    expect(await trace.cleanup({ source, days: 365_000, maxBytes: 1 })).toBe(500);
    // Counting the size may read the table a few times, but never once for each span.
    expect((await scans()) - before).toBeLessThan(50);
  });

  test("invalid byte budgets warn and still remove expired rows", async () => {
    const warning = spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      for (const [index, budget] of [0, 1.5, Number.NaN].entries()) {
        const source = `invalid-${index}`;
        const expired = await trace.complete({ source, name: "expired", startedAt: at, endedAt: at });
        await sql`UPDATE logging.trace_spans SET ended_at = now() - INTERVAL '2 days' WHERE trace_id = ${expired.traceId}`;
        const recent = await trace.complete({ source, name: "recent", startedAt: at, endedAt: at });
        await sql`UPDATE logging.trace_spans SET ended_at = now() WHERE trace_id = ${recent.traceId}`;
        expect(await trace.cleanup({ source, days: 1, maxBytes: budget })).toBe(1);
        expect(await trace.getSpan(expired)).toBeNull();
        expect(await trace.getSpan(recent)).not.toBeNull();
      }
      expect(warning).toHaveBeenCalledTimes(3);
    } finally {
      warning.mockRestore();
    }
  });

  test("the size counts every column of the stored tables", async () => {
    for (const [table, columns] of Object.entries<readonly string[]>(TRACE_STORAGE_COLUMNS)) {
      const stored = await sql<Array<{ name: string }>>`SELECT column_name AS name FROM information_schema.columns
        WHERE table_schema = 'logging' AND table_name = ${table} ORDER BY ordinal_position`;
      expect({ table, columns }).toEqual({ table, columns: stored.map((column) => column.name) });
    }
  });

  test("the size check reads no value that lies outside its row", async () => {
    await sql`INSERT INTO logging.trace_spans (trace_id, span_id, name, source, status, started_at, ended_at, duration_ms, attributes)
      SELECT md5('outside-' || i), 'span', 'large', 'outside', 'error', ${at}, ${at}, 1,
        (SELECT jsonb_object_agg(n, md5(i || '-' || n)) FROM generate_series(1, 200) n)
      FROM generate_series(1, 300) i`;
    const reads = async () => {
      // Every pooled connection reports what it has read, not only the one that answers below.
      await Promise.all(Array.from({ length: 40 }, () => sql`SELECT pg_stat_force_next_flush(), pg_sleep(0.05)`));
      const [row] = await sql<Array<{ rows: number; outside: number }>>`
        SELECT (heap_blks_read + heap_blks_hit)::int AS rows, (toast_blks_read + toast_blks_hit)::int AS outside
        FROM pg_statio_all_tables WHERE relid = 'logging.trace_spans'::regclass`;
      return row!;
    };
    const before = await reads();
    expect(await trace.cleanup({ days: 365_000, maxBytes: 2 ** 40 })).toBe(0);
    const after = await reads();
    expect(after.rows).toBeGreaterThan(before.rows);
    expect(after.outside).toBe(before.outside);
    // The stored size of those values still counts.
    const bytes = await storedBytes("trace_spans", "source = 'outside'");
    expect(bytes).toBeGreaterThan(300 * 6_000);
    expect(await trace.cleanup({ source: "outside", days: 365_000, maxBytes: bytes })).toBe(0);
    expect(await trace.cleanup({ source: "outside", days: 365_000, maxBytes: bytes - 1 })).toBe(1);
  });

  /** Ended spans with one event each and minute rows, `count` of each, all as old as `age`. */
  const addAged = async (source: string, name: string, count: number, age: string) => {
    await sql`INSERT INTO logging.trace_spans (trace_id, span_id, name, source, status, started_at, ended_at, duration_ms)
      SELECT md5(${source} || ${name} || i), 'span', ${name}, ${source}, 'error', now() - ${age}::interval, now() - ${age}::interval, 1
      FROM generate_series(1, ${count}::int) i`;
    await sql`INSERT INTO logging.trace_events (trace_id, span_id, name, body)
      SELECT md5(${source} || ${name} || i), 'span', 'detail', repeat('x', 500) FROM generate_series(1, ${count}::int) i`;
    await sql`INSERT INTO logging.run_minutes
      SELECT now() - ${age}::interval, now(), ${source}, 'test', 'job', ${name} || i, 1, 1, 1, ARRAY[1]::bigint[] FROM generate_series(1, ${count}::int) i`;
  };
  const left = async (source: string) => {
    const [row] = await sql<Array<{ spans: number; minutes: number }>>`SELECT
      (SELECT COUNT(*)::int FROM logging.trace_spans WHERE source = ${source}) AS spans,
      (SELECT COUNT(*)::int FROM logging.run_minutes WHERE source = ${source}) AS minutes`;
    return row!;
  };
  const keptBytes = async (source: string) =>
    (await storedBytes("trace_spans", `source = '${source}' AND name = 'kept'`)) +
    (await storedBytes(
      "trace_events",
      `trace_id IN (SELECT trace_id FROM logging.trace_spans WHERE source = '${source}' AND name = 'kept')`,
    )) +
    (await storedBytes("run_minutes", `source = '${source}' AND name LIKE 'kept%'`));

  test("rows that the cleanup by age is removing are not removed a second time by the size check", async () => {
    const source = "overlap";
    await addAged(source, "expired", 100, "31 days");
    // Expires while the check runs, so a later cleanup by age can take these as well.
    await addAged(source, "expiring", 100, "29 days 23 hours 30 minutes");
    await addAged(source, "kept", 100, "1 day");
    const maxBytes = await keptBytes(source);
    const removing = Promise.withResolvers<void>();
    const commit = Promise.withResolvers<void>();
    const byAge = sql.begin(async (tx) => {
      await tx`DELETE FROM logging.trace_spans WHERE source = ${source} AND ended_at < now() - INTERVAL '29 days'`;
      await tx`DELETE FROM logging.run_minutes WHERE source = ${source} AND bucket < now() - INTERVAL '29 days'`;
      removing.resolve();
      await commit.promise;
    });
    await removing.promise;
    try {
      // The other run still holds its rows: this one neither waits for them nor counts them.
      expect(await trace.cleanup({ source, days: 30, maxBytes })).toBe(0);
    } finally {
      commit.resolve();
      await byAge;
    }
    expect(await left(source)).toEqual({ spans: 100, minutes: 100 });
    expect(await trace.cleanup({ source, days: 30, maxBytes: maxBytes - 1 })).toBe(1);
  });

  test("both jobs at once end at the limit and not below it", async () => {
    const source = "both";
    await addAged(source, "expired", 12_000, "31 days");
    await addAged(source, "kept", 12_000, "1 day");
    const maxBytes = Math.floor((await keptBytes(source)) / 2);
    const [bySize, byAge] = await Promise.all([trace.cleanup({ source, days: 30, maxBytes }), trace.cleanup({ source, days: 30 })]);
    // Each run skips what the other one holds; the next cleanup by age takes the rest.
    const rest = await trace.cleanup({ source, days: 30 });
    // However the two meet, one check never removes too much.
    expect(await keptBytes(source)).toBeGreaterThan(maxBytes - 2_000);
    // What the other run takes while the check adds up can leave the rows over the limit. The next check ends at it.
    const next = await trace.cleanup({ source, days: 30, maxBytes });
    const rows = await left(source);
    expect(bySize + byAge + rest + next).toBe(48_000 - rows.spans - rows.minutes);
    const bytes = await keptBytes(source);
    expect(bytes).toBeLessThanOrEqual(maxBytes);
    expect(bytes).toBeGreaterThan(maxBytes - 2_000);
  });

  /** A cleanup by age in a second process, which runs to its end while the caller stands still. */
  const cleanupByAgeNow = (source: string, days: number) =>
    Bun.spawnSync(
      [
        process.execPath,
        "--eval",
        `const { bindPlatformClients } = await import(${JSON.stringify(`${import.meta.dir}/../../runtime/clients`)});
        const { trace } = await import(${JSON.stringify(`${import.meta.dir}/trace`)});
        bindPlatformClients({ sql: new Bun.SQL(process.env.DATABASE_URL), redis: null });
        await trace.cleanup(${JSON.stringify({ source, days })});
        process.exit(0);`,
      ],
      { env: process.env, stderr: "inherit" },
    ).exitCode;

  test("a check never removes too much, at whatever moment the cleanup by age runs", async () => {
    const source = "moment";
    // A size check looks at its signal between its statements. Each round lets the other run in at one of these
    // moments, until the check ends before the moment comes. Emptied tables keep the number of moments small.
    for (let moment = 1; ; moment++) {
      await sql`TRUNCATE logging.trace_spans, logging.trace_events, logging.run_minutes`;
      await addAged(source, "expiring", 100, "29 days 23 hours 30 minutes");
      await addAged(source, "kept", 100, "1 day");
      const maxBytes = Math.floor((await keptBytes(source)) / 2);
      const { signal } = new AbortController();
      let looks = 0;
      let exitCode: number | undefined;
      spyOn(signal, "throwIfAborted").mockImplementation(() => {
        // With one day less to keep, the other run already takes what expires within the hour.
        if (++looks === moment) exitCode = cleanupByAgeNow(source, 29);
      });
      await trace.cleanup({ source, days: 30, maxBytes, signal });
      if (looks < moment) break;
      expect(exitCode).toBe(0);
      expect(await keptBytes(source)).toBeGreaterThan(maxBytes - 2_000);
      await trace.cleanup({ source, days: 30, maxBytes });
      const bytes = await keptBytes(source);
      expect(bytes).toBeLessThanOrEqual(maxBytes);
      expect(bytes).toBeGreaterThan(maxBytes - 2_000);
    }
  });

  test("a check that is stopped between batches keeps what is within the limit, and the next one goes on", async () => {
    const source = "stopped";
    await sql`INSERT INTO logging.trace_spans (trace_id, span_id, name, source, status, started_at, ended_at, duration_ms)
      SELECT md5('stopped-' || i), 'span', 'routine', ${source}, 'ok', now(), now() - (30_000 - i) * INTERVAL '1 second', 1
      FROM generate_series(1, 25_000) i`;
    const open = await trace.start({ source, name: "open", startedAt: at });
    const newest = await sql<Array<{ trace_id: string }>>`SELECT trace_id FROM logging.trace_spans
      WHERE source = ${source} AND ended_at IS NOT NULL ORDER BY ended_at DESC LIMIT 100`;
    const maxBytes = await storedBytes(
      "trace_spans",
      `source = 'stopped' AND (ended_at IS NULL OR trace_id IN (${newest.map((row) => `'${row.trace_id}'`).join(",")}))`,
    );
    const uninterrupted = abortAtCheck(Number.POSITIVE_INFINITY, new Error("never"));
    await trace.cleanup({ source, days: 30, maxBytes: 2 ** 40, signal: uninterrupted.signal });
    // Two batches of 10,000 pass, then the process stops.
    const stopped = abortAtCheck(uninterrupted.seen.mock.calls.length + 3, new Error("process stops"));
    await expect(trace.cleanup({ source, days: 30, maxBytes, signal: stopped.signal })).rejects.toThrow("process stops");
    expect((await left(source)).spans).toBe(5_001);
    expect(await trace.cleanup({ source, days: 30, maxBytes })).toBe(4_900);
    const rows = await sql<Array<{ trace_id: string }>>`SELECT trace_id FROM logging.trace_spans
      WHERE source = ${source} AND ended_at IS NOT NULL ORDER BY ended_at DESC`;
    expect(rows).toEqual(newest);
    // Nothing completed fits into a few bytes, but open work stays.
    const warning = spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect(await trace.cleanup({ source, days: 30, maxBytes: 1 })).toBe(100);
      expect(warning).toHaveBeenCalledTimes(1);
    } finally {
      warning.mockRestore();
    }
    expect(await trace.getSpan(open)).not.toBeNull();
  });
});
