import { expect, test } from "bun:test";
import { SQL } from "bun";
import { createMigratedDatabase, databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { migrateAccountSourceGroups } from "./account-source-groups";

databaseSuite()("account source group storage", () => {
  test("a first start behind an open source write lets later source writes through and installs once it ends", async () => {
    const database = await createMigratedDatabase("account_source_groups");
    const pool = new SQL({ url: database.url, max: 2 });
    // Fails instead of queuing behind a migration that waits for the open write without a bound.
    const writer = new SQL({ url: database.url, max: 1, connection: { lock_timeout: "5000" } });
    const open = await pool.reserve();
    let migration: Promise<void> | undefined;
    try {
      await open`DROP TABLE auth.source_group_tombstones; DROP INDEX auth.groups_source_external_id`.simple();
      await open`BEGIN`.simple();
      await open`LOCK TABLE auth.sources IN ROW EXCLUSIVE MODE`.simple();
      migration = migrateAccountSourceGroups(pool);
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const [waiting] = await writer`SELECT 1 FROM pg_locks WHERE relation = 'auth.sources'::regclass AND NOT granted`;
        if (waiting) break;
        await Bun.sleep(50);
      }
      await writer`UPDATE auth.sources SET id = id WHERE false`;
      await open`COMMIT`.simple();
      await migration;
      const [installed] = await writer`SELECT to_regclass('auth.source_group_tombstones') IS NOT NULL AS tombstones,
        (SELECT indisunique FROM pg_index WHERE indexrelid = to_regclass('auth.groups_source_external_id')) AS unique_external_id`;
      expect(installed).toEqual({ tombstones: true, unique_external_id: true });
    } finally {
      await open`ROLLBACK`.simple();
      open.release();
      await Promise.allSettled([migration]);
      await Promise.all([pool.close(), writer.close()]);
      await database.drop();
    }
  });
});
