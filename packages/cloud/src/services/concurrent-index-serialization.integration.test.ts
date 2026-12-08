import { afterAll, beforeAll, expect, test } from "bun:test";
import { suiteFor, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { startProcessSync } from "../_internal/process-sync";
import { sql } from "../runtime/clients";
import { type ConcurrentIndex, ensureConcurrentIndexes } from "./concurrent-index";
import { logger } from "./logging";

suiteFor("database", "nats")("concurrent index serialization keys", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let runtime: Awaited<ReturnType<typeof startProcessSync>>;
  const log = logger("index-serialization-test");
  const first: ConcurrentIndex = { name: "first_idx", table: "index_serialization.first", definition: "(id)" };
  const second: ConcurrentIndex = { name: "second_idx", table: "index_serialization.second", definition: "(id)" };
  beforeAll(async () => {
    database = await useMigratedDatabase("index_serialization");
    runtime = await startProcessSync({ application: "index-serialization-test" });
    await sql`CREATE SCHEMA index_serialization`.simple();
    await sql`CREATE TABLE index_serialization.first (id int)`.simple();
    await sql`CREATE TABLE index_serialization.second (id int)`.simple();
  }, 120_000);
  afterAll(async () => {
    await runtime?.stop();
    await sql.close();
    await database?.drop();
  }, 60_000);

  test("the same key serializes different tables, while another key permits an independent table build", async () => {
    const writer = await sql.reserve();
    let building: ReturnType<typeof ensureConcurrentIndexes> | undefined;
    try {
      await writer`BEGIN`.simple();
      await writer`LOCK TABLE index_serialization.first IN ROW EXCLUSIVE MODE`.simple();
      building = ensureConcurrentIndexes([first], { log, purpose: "first", serializationKey: "test:shared" });
      for (const deadline = performance.now() + 10_000; ; ) {
        const progress = await sql`SELECT 1 FROM pg_stat_progress_create_index
          WHERE relid=to_regclass($$index_serialization.first$$)`;
        if (progress.length) break;
        if (performance.now() > deadline) throw new Error("First build never waited for the writer");
        await Bun.sleep(0);
      }
      expect(await ensureConcurrentIndexes([second], { log, purpose: "second", serializationKey: "test:shared" })).toBe("busy");
      expect(await sql`SELECT 1 WHERE to_regclass($$index_serialization.second_idx$$) IS NOT NULL`).toHaveLength(0);
      expect(await ensureConcurrentIndexes([second], { log, purpose: "independent", serializationKey: "test:other" })).toBe("built");
    } finally {
      await writer`ROLLBACK`.simple();
      writer.release();
      await building;
    }
    expect(await building).toBe("built");
    expect(
      await sql`SELECT 1 FROM pg_index WHERE indexrelid IN (to_regclass($$index_serialization.first_idx$$),
      to_regclass($$index_serialization.second_idx$$)) AND indisvalid`,
    ).toHaveLength(2);
  });

  test("an explicit key uses the same nonempty, 96-byte UTF-8 name budget as a Sync mutex", async () => {
    for (const serializationKey of ["", "x".repeat(97), "é".repeat(49)]) {
      expect(await ensureConcurrentIndexes([], { log, purpose: "invalid", serializationKey })).toBe("failed");
    }
    expect(await ensureConcurrentIndexes([], { log, purpose: "maximum", serializationKey: "é".repeat(48) })).toBe("ready");
    expect(await ensureConcurrentIndexes([], { log, purpose: "default" })).toBe("ready");
  });
});
