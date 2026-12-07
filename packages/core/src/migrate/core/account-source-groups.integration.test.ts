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
      await open`DROP TABLE auth.source_group_tombstones`.simple();
      await open`BEGIN`.simple();
      await open`LOCK TABLE auth.sources IN ROW EXCLUSIVE MODE`.simple();
      migration = migrateAccountSourceGroups(pool);
      let waiting = false;
      for (let attempt = 0; attempt < 100 && !waiting; attempt += 1) {
        waiting = (await writer`SELECT 1 FROM pg_locks WHERE relation = 'auth.sources'::regclass AND NOT granted`).length > 0;
        if (!waiting) await Bun.sleep(50);
      }
      expect(waiting).toBe(true);
      await writer`UPDATE auth.sources SET id = id WHERE false`;
      await open`COMMIT`.simple();
      await migration;
      const [installed] = await writer`SELECT to_regclass('auth.source_group_tombstones') IS NOT NULL AS tombstones`;
      expect(installed).toEqual({ tombstones: true });
    } finally {
      await open`ROLLBACK`.simple();
      open.release();
      await Promise.allSettled([migration]);
      await Promise.all([pool.close(), writer.close()]);
      await database.drop();
    }
  });

  test("concurrent first starts create the table once, and all of them succeed", async () => {
    const database = await createMigratedDatabase("account_source_groups_concurrent");
    const clients = Array.from({ length: 4 }, () => new SQL({ url: database.url, max: 1 }));
    try {
      await clients[0]!`DROP TABLE auth.source_group_tombstones`.simple();
      await Promise.all(clients.map((client) => migrateAccountSourceGroups(client)));
      const [installed] = await clients[0]!`SELECT to_regclass('auth.source_group_tombstones') IS NOT NULL AS tombstones`;
      expect(installed).toEqual({ tombstones: true });
    } finally {
      await Promise.all(clients.map((client) => client.close()));
      await database.drop();
    }
  });
});
