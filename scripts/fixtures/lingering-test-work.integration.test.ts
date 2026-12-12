import { afterAll, beforeAll, expect } from "bun:test";
import { SQL } from "bun";
import { createDisposableDatabase, endLingeringTestWork, ownTestDatabase, testFor } from "../../scripts/fixtures/test-infra";

const postgresTest = testFor("database");
let database: Awaited<ReturnType<typeof createDisposableDatabase>>;
let client: SQL;

beforeAll(async () => {
  if (!process.env.CLOUD_TEST_DATABASE_URL) return;
  database = await createDisposableDatabase("lingering_locks");
  ownTestDatabase(database.name);
  client = new SQL(database.url, { max: 9 });
  await client`CREATE TABLE lock_probe (id int)`;
});

afterAll(async () => {
  if (client) await client.close();
  if (database) await database.drop();
});

postgresTest("ending idle transactions waits until their locks are released", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const work = Array.from({ length: 8 }, (_, index) =>
    client
      .begin(async (tx) => {
        await tx`LOCK TABLE lock_probe IN ACCESS SHARE MODE`;
        // Enough distinct locks to expose backend-exit cleanup under contention,
        // without approaching PostgreSQL's default shared lock-table capacity.
        await tx`SELECT pg_advisory_xact_lock(${index}, n) FROM generate_series(1, 128) AS n`;
        await held;
      })
      .catch((error: unknown) => error),
  );
  try {
    for (const deadline = performance.now() + 2_000; ; ) {
      const [row] = await client<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND state = 'idle in transaction'
          AND state_change < now() - interval '250 milliseconds'`;
      if (row?.n === work.length) break;
      if (performance.now() > deadline) throw new Error("Transactions never reached the cleanup threshold");
      await Bun.sleep(10);
    }
    const reports = await endLingeringTestWork();
    // Check at the fixture boundary, before awaiting the client-side rejection.
    const [row] = await client<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_locks
      WHERE database = (SELECT oid FROM pg_database WHERE datname = current_database())
        AND pid <> pg_backend_pid() AND granted`;
    expect(row?.n).toBe(0);
    expect(reports.filter((report) => report.includes("ended idle in transaction"))).toHaveLength(work.length);
    for (const result of await Promise.all(work)) expect(result).toBeInstanceOf(Error);
    await client`TRUNCATE lock_probe`;
  } finally {
    release();
    await Promise.all(work);
  }
});

postgresTest("a PID whose current database differs from its stale snapshot is left alone", async () => {
  const probeDatabase = await createDisposableDatabase("lingering_reused_pid");
  const probe = new SQL(probeDatabase.url, { max: 2 });
  const held = await probe.reserve();
  try {
    await held`BEGIN`;
    await held`SET LOCAL application_name = 'termination_reuse_probe'`;
    await probe`CREATE SEQUENCE activity_snapshot_reads`;
    // A real idle backend appears owned in the first snapshot, then belongs to
    // another database at the signal boundary. No OS PID reuse is needed.
    await probe`CREATE VIEW public.pg_stat_activity AS
      WITH snapshot AS MATERIALIZED (
        SELECT *, nextval('public.activity_snapshot_reads') AS snapshot_read FROM pg_catalog.pg_stat_activity
        WHERE datname = current_database() AND application_name = 'termination_reuse_probe'
      )
      SELECT pid, CASE WHEN snapshot_read = 1 THEN 'stale_pid_owner_test' ELSE datname END AS datname,
        state, state_change, query, wait_event_type, wait_event FROM snapshot`;
    for (const deadline = performance.now() + 2_000; ; ) {
      const [row] = await probe<{ ready: boolean }[]>`SELECT EXISTS(SELECT FROM pg_catalog.pg_stat_activity
        WHERE datname = current_database() AND application_name = 'termination_reuse_probe'
          AND state = 'idle in transaction' AND state_change < now() - interval '250 milliseconds') AS ready`;
      if (row?.ready) break;
      if (performance.now() > deadline) throw new Error("Protected backend never reached the cleanup threshold");
      await Bun.sleep(10);
    }
    const target = new URL(probeDatabase.url);
    target.searchParams.set("search_path", "public,pg_catalog");
    const child = Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        "--eval",
        `
        const { ownTestDatabase, endLingeringTestWork } = await import(${JSON.stringify(`${import.meta.dir}/test-infra.ts`)});
        ownTestDatabase("stale_pid_owner_test");
        const reports = await endLingeringTestWork();
        if (reports.length !== 1) throw new Error("The stale snapshot was not selected");
        console.log("stale snapshot ignored");
        process.exit(0);
      `,
      ],
      {
        env: { PATH: process.env.PATH, BUN_OPTIONS: "--no-env-file", CLOUD_TEST_DATABASE_URL: target.toString() },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const timeout = setTimeout(() => child.kill(), 5_000);
    try {
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      expect(code, stderr).toBe(0);
      expect(stdout).toContain("stale snapshot ignored");
      expect((await held<{ n: number }[]>`SELECT 1 AS n`)[0]?.n).toBe(1);
    } finally {
      clearTimeout(timeout);
      if (child.exitCode === null) child.kill();
      await child.exited;
    }
  } finally {
    await held`ROLLBACK`.catch(() => {});
    held.release();
    await probe.close();
    await probeDatabase.drop();
  }
});
