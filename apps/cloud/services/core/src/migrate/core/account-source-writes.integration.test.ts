import { expect, test } from "bun:test";
import { SQL } from "bun";
import { createMigratedDatabase, databaseSuite } from "../../../../../../../scripts/fixtures/test-infra";
import { migrateAccountSourceWrites } from "./account-source-writes";

databaseSuite()("account source write storage", () => {
  test("concurrent first starts install it once, and both starts succeed", async () => {
    const database = await createMigratedDatabase("account_source_writes");
    const clients = Array.from({ length: 4 }, () => new SQL({ url: database.url, max: 1 }));
    try {
      await clients[0]!.unsafe(`DROP FUNCTION auth.account_source_handles(), auth.account_source_fence(), auth.account_source_switch(), auth.account_source_owned(text) CASCADE;
        DROP TABLE auth.handle_reservations, auth.source_id_ranges, auth.source_names;
        ALTER TABLE auth.sources DROP COLUMN app_owned, DROP COLUMN sync_generation, DROP COLUMN final_observed_at;
        ALTER TABLE auth.users DROP COLUMN source_observed_at;`);
      await Promise.all(clients.map((client) => migrateAccountSourceWrites(client)));
      const triggers = await clients[0]!<{ table: string }[]>`SELECT tgrelid::regclass::text AS table FROM pg_trigger
        WHERE tgname IN ('account_source_fence', 'account_source_handles')`;
      expect(triggers.map((row) => row.table).sort()).toEqual([
        "auth.group_groups_v2",
        "auth.group_manager_groups_v2",
        "auth.group_manager_users_v2",
        "auth.groups",
        "auth.groups",
        "auth.ipa_user_effective_groups",
        "auth.user_groups_v2",
        "auth.users",
        "auth.users",
      ]);
    } finally {
      await Promise.all(clients.map((client) => client.close()));
      await database.drop();
    }
  });
});
