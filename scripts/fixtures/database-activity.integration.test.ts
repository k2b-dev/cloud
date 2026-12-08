import { expect } from "bun:test";
import { SQL } from "bun";
import { createDisposableDatabase, testFor, testInfra } from "../../scripts/fixtures/test-infra";
import { describeDatabaseActivity } from "./database-activity";

const postgresTest = testFor("database");

postgresTest("names a running statement, what it waits on and who blocks it", async () => {
  const url = testInfra.database!;
  const holder = new SQL({ url, max: 1 });
  const waiter = new SQL({ url, max: 1 });
  const key = Math.floor(Math.random() * 1_000_000_000);
  try {
    const held = await holder.reserve();
    await held`SELECT pg_advisory_lock(${key}::bigint)`;
    const [{ pid }] = await held<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    const waiting = waiter`SELECT pg_advisory_lock(${key}::bigint)`.then(() => waiter`SELECT pg_advisory_unlock(${key}::bigint)`);
    let report = "";
    for (let attempt = 0; attempt < 100 && !report.includes(`blocked by ${pid}`); attempt += 1) {
      report = await describeDatabaseActivity(url);
      await Bun.sleep(50);
    }
    expect(report).toContain(`blocked by ${pid}`);
    expect(report).toContain("wait=Lock:advisory");
    expect(report).toContain("SELECT pg_advisory_lock");
    await held`SELECT pg_advisory_unlock(${key}::bigint)`;
    await waiting;
    held.release();
  } finally {
    await Promise.all([holder.close(), waiter.close()]);
  }
});

postgresTest("says so when it cannot reach the server instead of failing the run", async () => {
  expect(await describeDatabaseActivity("postgres://nobody:nobody@127.0.0.1:1/none_test")).toStartWith("Database activity unavailable:");
});

postgresTest("the snapshot connection cancels a stalled activity read at its statement budget", async () => {
  const database = await createDisposableDatabase("activity_timeout");
  const sql = new SQL({ url: database.url, max: 1 });
  try {
    // A private stand-in view stalls the helper's unchanged query, proving the budget on its actual connection.
    await sql`
      CREATE VIEW public.pg_stat_activity AS
      SELECT -1::int AS pid, current_database() AS datname, now() AS query_start,
        NULL::text AS wait_event_type, NULL::text AS wait_event, 'slow activity fixture'::text AS query,
        'client backend'::text AS backend_type, 'active'::text AS state
      FROM pg_catalog.pg_sleep(3)
    `;
    const target = new URL(database.url);
    target.searchParams.set("search_path", "public,pg_catalog");
    const report = await describeDatabaseActivity(target.toString(), 1);
    expect(report).toStartWith("Database activity unavailable:");
    expect(report).toContain("canceling statement due to statement timeout");
  } finally {
    await sql.close();
    await database.drop();
  }
});
