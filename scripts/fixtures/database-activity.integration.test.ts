import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import { createDisposableDatabase, testFor, testInfra } from "../../scripts/fixtures/test-infra";
import { describeDatabaseActivity, statementWithoutValues } from "./database-activity";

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
    for (let attempt = 0; attempt < 100 && !report.includes(`held up by [${pid}]`); attempt += 1) {
      report = await describeDatabaseActivity(url);
      await Bun.sleep(50);
    }
    expect(report).toContain(`waits for Lock:advisory, held up by [${pid}]`);
    // The holder's transaction is over, so only its session still holds the lock.
    expect(report).toContain(`[${pid}] ${decodeURIComponent(new URL(url).pathname.slice(1))}: idle for`);
    expect(report).toContain("SELECT pg_advisory_lock");
    await held`SELECT pg_advisory_unlock(${key}::bigint)`;
    await waiting;
    held.release();
  } finally {
    await Promise.all([holder.close(), waiter.close()]);
  }
});

test.each([
  [`UPDATE t SET a = 'Ada''s' WHERE id = 42 AND b = $1`, "UPDATE t SET a = ? WHERE id = ? AND b = $1"],
  [String.raw`SELECT E'it\'s private', t1.c2 FROM t1`, "SELECT ?, t1.c2 FROM t1"],
  ["SELECT 1 -- don't\n, 'private' /* can't */, 'private'", "SELECT ? , ? , ?"],
  ["SELECT $$private$$, $tag$pri$$vate$tag$, 1.5e3", "SELECT ?, ?, ?"],
  [`DROP DATABASE "it's_1_test" WITH (FORCE)`, `DROP DATABASE "it's_1_test" WITH (FORCE)`],
  ["INSERT INTO t VALUES ('cut off by the server", "INSERT INTO t VALUES (?"],
])("a statement is shown without its values: %s", (query, shown) => {
  expect(statementWithoutValues(query)).toBe(shown);
});

// Bun ends the process right after its last hook, so a child suite shows what a log really holds.
postgresTest(
  "a cleanup that runs out of time names its place, its statement and the connection that holds it up",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "cloud-hook-activity-"));
    const database = await createDisposableDatabase("hook_activity");
    try {
      await writeFile(
        join(directory, "held.test.ts"),
        `import { afterAll, beforeAll, test } from "bun:test";
import { SQL } from "bun";
const client = new SQL(process.env.CLOUD_TEST_DATABASE_URL, { max: 1 });
const open = new SQL(process.env.CLOUD_TEST_DATABASE_URL, { max: 1 });
beforeAll(async () => {
  await client\`CREATE TABLE people (name text)\`;
  await client\`INSERT INTO people VALUES ('private-row')\`;
  await open\`BEGIN\`;
  await open.unsafe("UPDATE people SET name = 'private-new' WHERE name = 'private-row'");
});
test("passes", () => {});
afterAll(async () => {
  await client.unsafe("DELETE FROM people WHERE name = 'private-row'");
});
`,
      );
      const child = Bun.spawn(
        [
          process.execPath,
          "--no-env-file",
          "test",
          "--timeout",
          "4000",
          "--preload",
          join(import.meta.dir, "test-infra.ts"),
          "held.test.ts",
        ],
        {
          cwd: directory,
          env: { PATH: process.env.PATH, BUN_OPTIONS: "--no-env-file", CLOUD_TEST_DATABASE_URL: database.url },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      const output = stdout + stderr;
      expect(code, output).toBe(1);
      expect(output).toMatch(/afterAll at \S*held\.test\.ts:12 still runs after 2 s, its limit is 4 s\./);
      const [, holder] =
        output.match(/waits for Lock:transactionid, held up by \[(\d+)\]\n\s+statement: DELETE FROM people WHERE name = \?/) ?? [];
      expect(holder, output).toBeDefined();
      expect(output).toMatch(
        new RegExp(`\\[${holder}\\] \\S+: idle in transaction for .*\\n\\s+last statement: UPDATE people SET name = \\? WHERE name = \\?`),
      );
      expect(output).not.toContain("private");
    } finally {
      await database.drop();
      await rm(directory, { recursive: true, force: true });
    }
  },
  20_000,
);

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
        now() AS state_change, now() AS xact_start, NULL::text AS wait_event_type, NULL::text AS wait_event, 'slow activity fixture'::text AS query,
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
