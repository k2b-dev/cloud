import { afterAll, beforeAll, expect } from "bun:test";
import { sql } from "../../packages/cloud/src/runtime/clients";
import { buildConcurrentIndexesInBackground, settleBackgroundIndexBuilds } from "../../packages/cloud/src/services/concurrent-index";
import { logger } from "../../packages/cloud/src/services/logging";
import { testFor, testInfra, useFreshDatabase } from "../../scripts/fixtures/test-infra";

// #4871: a migration in one test started an index build that still ran when the next test dropped the table's schema.
// The build waits for every older transaction and the DROP waited for the build's lock, so Postgres ended the DROP.
const postgresTest = testFor("database");
const index = { name: "fixture_items_at", table: "fixture.items", definition: "(at)" };
let database: Awaited<ReturnType<typeof useFreshDatabase>> | undefined;
let writerEnded: Promise<void> | undefined;

beforeAll(async () => {
  if (!testInfra.database) return;
  database = await useFreshDatabase("index_build_settle");
  await sql`CREATE SCHEMA fixture`.simple();
  await sql`CREATE TABLE fixture.items(id INT PRIMARY KEY, at TIMESTAMPTZ)`.simple();
});
afterAll(async () => {
  if (!database) return;
  await writerEnded;
  await sql.close();
  await database.drop();
});

postgresTest("a test may end while the index build it started still waits for a writer of the table", async () => {
  const writer = await sql.reserve();
  await writer`BEGIN`.simple();
  await writer`LOCK TABLE fixture.items IN ROW EXCLUSIVE MODE`.simple();
  void buildConcurrentIndexesInBackground([index], { log: logger("index-build-settle-test"), purpose: "fixture" });
  for (;;) {
    const [build] = await sql`SELECT pid FROM pg_catalog.pg_stat_progress_create_index WHERE relid = to_regclass('fixture.items')`;
    if (build) break;
    await Bun.sleep(25);
  }
  // A statement just now: the guard that ends work idle after its test leaves this writer alone.
  await writer`SELECT 1`.simple();
  // The writer ends after this test, while the next test already runs unless the fixture waits for the build.
  writerEnded = new Promise((resolve) => setTimeout(resolve, 500)).then(() => writer`COMMIT`.simple()).then(() => writer.release());
});

postgresTest("the next test starts once that build ended, so its DDL never meets the build", async () => {
  expect(await settleBackgroundIndexBuilds(0)).toBe(true);
  expect(await sql`SELECT pid FROM pg_catalog.pg_stat_progress_create_index`).toHaveLength(0);
  // The fixture DDL that #4871 ran into a running build.
  await sql`DROP SCHEMA fixture CASCADE`.simple();
});
