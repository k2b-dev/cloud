import { expect, test } from "bun:test";
import { createMigratedDatabase, databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { migrateAccountSourceMemberships } from "./account-source-memberships";

databaseSuite()("account source membership observations", () => {
  test("the membership observation column is nullable without a default and rerunning migration leaves accounts unchanged", async () => {
    const database = await createMigratedDatabase("account_source_memberships");
    const { SQL } = await import("bun");
    const db = new SQL(database.url);
    try {
      const [column] = await db`SELECT is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = 'auth' AND table_name = 'users' AND column_name = 'memberships_observed_at'`;
      expect(column).toEqual({ is_nullable: "YES", column_default: null });
      await db`INSERT INTO auth.users (uid, source, profile) VALUES ('retained', 'core', 'user')`;
      const before = await db`SELECT id, uid, source_observed_at, memberships_observed_at FROM auth.users WHERE uid = 'retained'`;
      expect(before[0]?.memberships_observed_at).toBeNull();
      await migrateAccountSourceMemberships(db);
      expect(await db`SELECT id, uid, source_observed_at, memberships_observed_at FROM auth.users WHERE uid = 'retained'`).toEqual(before);
    } finally {
      await db.close();
      await database.drop();
    }
  });
});
