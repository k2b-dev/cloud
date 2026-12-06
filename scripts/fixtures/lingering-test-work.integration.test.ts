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
