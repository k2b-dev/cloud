import { expect, test } from "bun:test";
import { SQL } from "bun";
import { createMigratedDatabase, databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { migrateAccountSourceIsolation } from "./account-source-isolation";

const refusal = "Account source writes require a READ COMMITTED transaction";
const fenceFunction = async (db: SQL) => {
  const [row] = await db<{ guarded: boolean; version: string }[]>`SELECT prosrc LIKE '%transaction_isolation%' AS guarded,
    xmin::text AS version FROM pg_proc WHERE oid = 'auth.account_source_owned(text)'::regprocedure`;
  return row;
};

databaseSuite()("account source isolation", () => {
  test("the fence refuses a frozen snapshot before its source lock and keeps READ COMMITTED writers as they were", async () => {
    const database = await createMigratedDatabase("account_source_isolation");
    const db = new SQL(database.url);
    const holder = await db.reserve();
    try {
      await db`INSERT INTO auth.sources (id) VALUES ('freeipa') ON CONFLICT (id) DO NOTHING`;
      const [user] = await db<{ id: string }[]>`INSERT INTO auth.users (uid, source, profile) VALUES ('ada', 'freeipa', 'user')
        RETURNING id`;
      await db`INSERT INTO auth.users (uid, source, profile) VALUES ('root', 'core', 'user')`;
      // A running switch holds the source lock exclusively: a refused writer must not wait for it.
      await holder`BEGIN`;
      await holder`SELECT pg_advisory_xact_lock(hashtextextended('core.auth.source:freeipa', 0))`;
      for (const isolation of ["REPEATABLE READ", "SERIALIZABLE"]) {
        await db.begin(`ISOLATION LEVEL ${isolation}`, async (tx) => {
          await tx`SET LOCAL lock_timeout = '500ms'`;
          // Direct callers (account-source writers, Core's account guard) and the fence trigger use the same function.
          await expect(tx.savepoint((sp) => sp`SELECT auth.account_source_owned('freeipa')`)).rejects.toThrow(refusal);
          await expect(tx.savepoint((sp) => sp`UPDATE auth.users SET display_name = 'Ada' WHERE id = ${user?.id}::uuid`)).rejects.toThrow(
            refusal,
          );
          // Core accounts never reach the fence, whatever the isolation.
          const core = await tx`UPDATE auth.users SET display_name = 'Root' WHERE uid = 'root' RETURNING id`;
          expect(core).toHaveLength(1);
        });
      }
      await holder`COMMIT`;
      const [fence] = await db<{ owned: boolean }[]>`SELECT auth.account_source_owned('freeipa') AS owned`;
      expect(fence?.owned).toBe(false);
      const written = await db`UPDATE auth.users SET display_name = 'Ada' WHERE id = ${user?.id}::uuid RETURNING id`;
      expect(written).toHaveLength(1);
    } finally {
      holder.release();
      await db.close();
      await database.drop();
    }
  });

  test("concurrent first starts install the guard once and a rerun leaves it unchanged", async () => {
    const database = await createMigratedDatabase("account_source_isolation_starts");
    const clients = Array.from({ length: 4 }, () => new SQL({ url: database.url, max: 1 }));
    const [db] = clients as [SQL, ...SQL[]];
    try {
      // The function as account-source-writes installs it, before this migration.
      await db.unsafe(`CREATE OR REPLACE FUNCTION auth.account_source_owned(p_source text) RETURNS boolean LANGUAGE plpgsql AS $$
        DECLARE v_owned boolean;
        BEGIN
          PERFORM pg_advisory_xact_lock_shared(hashtextextended('core.auth.source:' || p_source, 0));
          SELECT s.app_owned INTO v_owned FROM auth.sources s WHERE s.id = p_source;
          RETURN coalesce(v_owned, false);
        END $$`);
      expect((await fenceFunction(db))?.guarded).toBe(false);
      await Promise.all(clients.map((client) => migrateAccountSourceIsolation(client)));
      const installed = await fenceFunction(db);
      expect(installed?.guarded).toBe(true);
      await migrateAccountSourceIsolation(db);
      expect((await fenceFunction(db))?.version).toBe(installed?.version);
    } finally {
      await Promise.all(clients.map((client) => client.close()));
      await database.drop();
    }
  });
});
