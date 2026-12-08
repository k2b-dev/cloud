import { expect, test } from "bun:test";
import { SQL } from "bun";
import { createMigratedDatabase, databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { migrateAccountSourceIsolation } from "./account-source-isolation";

const refusal = "Account source writes require a READ COMMITTED transaction";

databaseSuite()("account source isolation", () => {
  test("the fence refuses a frozen snapshot before its source lock and keeps READ COMMITTED writers as they were", async () => {
    const database = await createMigratedDatabase("account_source_isolation");
    const db = new SQL(database.url);
    try {
      await db`INSERT INTO auth.sources (id) VALUES ('freeipa') ON CONFLICT (id) DO NOTHING`;
      const [user] = await db<{ id: string }[]>`INSERT INTO auth.users (uid, source, profile) VALUES ('ada', 'freeipa', 'user')
        RETURNING id`;
      for (const isolation of ["REPEATABLE READ", "SERIALIZABLE"]) {
        await db.begin(`ISOLATION LEVEL ${isolation}`, async (tx) => {
          // Direct callers (account-source writers, Core's account guard) and the fence trigger use the same function.
          await expect(tx.savepoint((sp) => sp`SELECT auth.account_source_owned('freeipa')`)).rejects.toThrow(refusal);
          await expect(tx.savepoint((sp) => sp`UPDATE auth.users SET display_name = 'Ada' WHERE id = ${user?.id}::uuid`)).rejects.toThrow(
            refusal,
          );
          const locks = await tx`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()`;
          expect(locks).toHaveLength(0);
        });
      }
      const [fence] = await db<{ owned: boolean }[]>`SELECT auth.account_source_owned('freeipa') AS owned`;
      expect(fence?.owned).toBe(false);
      await db`UPDATE auth.users SET display_name = 'Ada' WHERE id = ${user?.id}::uuid`;
      // Core accounts never reach the fence, whatever the isolation.
      await db.begin("ISOLATION LEVEL REPEATABLE READ", (tx) => tx`UPDATE auth.users SET display_name = 'Root' WHERE source = 'core'`);
      const before = await db`SELECT prosrc FROM pg_proc WHERE oid = 'auth.account_source_owned(text)'::regprocedure`;
      await migrateAccountSourceIsolation(db);
      expect(await db`SELECT prosrc FROM pg_proc WHERE oid = 'auth.account_source_owned(text)'::regprocedure`).toEqual(before);
    } finally {
      await db.close();
      await database.drop();
    }
  });
});
