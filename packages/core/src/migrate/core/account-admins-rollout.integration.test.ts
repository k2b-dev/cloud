import { expect, test } from "bun:test";
import { encryptValue } from "@k2b/cloud/services/settings/crypto";
import { SQL } from "bun";
import { createMigratedDatabase, databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { migrateAccountAdmins } from "./account-admins";
import { migrate as migrateRoomAccess } from "./room-access-events";

databaseSuite()("account administrator upgrade with installed live triggers", () => {
  test("backfills a populated installation without expanding live recipients", async () => {
    const database = await createMigratedDatabase("admin_rollout");
    const db = new SQL(database.url);
    try {
      // Reconstruct the previous schema on a fully migrated copy. The real live
      // functions and unrelated triggers must stay installed during the upgrade.
      await db.unsafe(`DROP FUNCTION auth.account_source_handles(), auth.account_source_fence(), auth.account_source_switch(), auth.account_source_owned(text) CASCADE;
        DROP TABLE auth.source_switch_tickets, auth.source_operations, auth.source_group_tombstones, auth.source_change_tickets, auth.handle_reservations, auth.source_id_ranges, auth.source_names;
        ALTER TABLE auth.users DROP COLUMN source_observed_at;
        DROP TRIGGER protect_account_admin_setting ON settings.entries;
        DELETE FROM settings.migrations WHERE name='account-admin-fields-v1';
        DELETE FROM settings.entries WHERE key='freeipa.admin_groups';
        DROP TRIGGER account_source_compatibility_admin ON auth.users;
        DROP TRIGGER account_admin_compatibility_projection ON auth.users;
        DROP TRIGGER account_admin_compatibility_projection_insert ON auth.users;
        DROP TRIGGER retain_account_admin_compatibility ON auth.ipa_user_effective_groups;
        DROP TRIGGER retain_account_admin_compatibility_insert ON auth.ipa_user_effective_groups;
        DROP TRIGGER retain_account_admin_compatibility_update ON auth.ipa_user_effective_groups;
        DROP FUNCTION auth.account_source_compatibility_admin();
        DROP FUNCTION auth.account_admin_compatibility_projection();
        DROP FUNCTION auth.retain_account_admin_compatibility();
        DROP FUNCTION auth.protect_account_admin_setting();
        DROP TABLE auth.sources;
        ALTER TABLE auth.users DROP COLUMN is_admin CASCADE, DROP COLUMN admin_claim, DROP COLUMN admin_observed_at;`);
      await db`INSERT INTO settings.entries(key,value) VALUES ('freeipa.groups.admin',${await encryptValue(["directory-admins"])})
        ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`;
      await db`INSERT INTO auth.users(uid,source,profile,admin)
        SELECT 'rollout-person-'||i,CASE WHEN i % 2=0 THEN 'core' ELSE 'freeipa' END,'user',i % 20=0
        FROM generate_series(1,10000) i`;
      await db`INSERT INTO auth.groups(cn,name,source)
        SELECT 'rollout-group-'||i,'rollout-group-'||i,'core' FROM generate_series(1,200) i`;
      await db`INSERT INTO auth.user_groups_v2(user_id,group_id)
        SELECT u.id,g.id FROM auth.users u JOIN auth.groups g
          ON g.name='rollout-group-'||((split_part(u.uid,'-',3)::int % 200)+1)`;
      await db`INSERT INTO auth.ipa_user_effective_groups(user_id,group_name)
        SELECT id,'directory-admins' FROM auth.users WHERE source='freeipa'`;
      await db`INSERT INTO auth.service_accounts(name,kind)
        SELECT 'rollout-service-'||i,'standalone' FROM generate_series(1,500) i`;
      await db`DELETE FROM events.outbox`;
      const started = performance.now();
      await migrateAccountAdmins(db);
      const elapsedMs = Math.round(performance.now() - started);
      console.info("Administrator upgrade fixture", { users: 10000, groups: 200, serviceAccounts: 500, elapsedMs });
      expect(elapsedMs).toBeLessThan(10_000);
      const [population] = await db`SELECT count(*)::int AS n FROM auth.users WHERE is_admin AND profile='user'`;
      expect(population?.n).toBe(5500);
      // One global setting invalidation suffices. Backfill must not enumerate
      // group members or service accounts, or publish one event per admin.
      expect(await db`SELECT 1 FROM events.outbox WHERE ordering_key<>'identity.access'`).toHaveLength(0);
      await migrateAccountAdmins(db);
      expect((await db`SELECT count(*)::int AS n FROM auth.users WHERE is_admin`)[0]?.n).toBe(5500);
      await migrateRoomAccess(db);
      // This is the last release's startup statement. It must not replace the
      // new field's independent invalidation trigger.
      await db.unsafe(`CREATE OR REPLACE TRIGGER room_account_changed
        AFTER UPDATE OF auth_epoch, account_expires, provider, source, profile, admin OR DELETE ON auth.users
        FOR EACH ROW EXECUTE FUNCTION auth.enqueue_identity_access_changed()`);
      expect(await db`SELECT 1 FROM pg_trigger WHERE tgrelid='auth.users'::regclass AND tgname='room_account_admin_changed'`).toHaveLength(
        1,
      );
      await db`DELETE FROM events.outbox`;
      const [person] = await db`UPDATE auth.users SET is_admin=false WHERE uid='rollout-person-1' RETURNING id`;
      expect(await db`SELECT 1 FROM events.outbox WHERE payload->'d'->>'userId'=${person!.id}`).not.toHaveLength(0);
      // Last-release statements set provider only. BEFORE-trigger changes to
      // source/is_admin must still maintain the projection used by old readers.
      await db`UPDATE auth.users SET provider='local',profile='guest',admin=false WHERE uid='rollout-person-3'`;
      expect(
        await db`SELECT 1 FROM auth.ipa_user_effective_groups eg JOIN auth.users u ON u.id=eg.user_id
        WHERE u.uid='rollout-person-3' AND eg.group_name='cloud:admin'`,
      ).toHaveLength(0);
      await db`UPDATE auth.users SET provider='ipa',profile='user',admin=false WHERE uid='rollout-person-3'`;
      expect((await db`SELECT is_admin FROM auth.users WHERE uid='rollout-person-3'`)[0]?.is_admin).toBe(false);
      expect(
        await db`SELECT 1 FROM auth.ipa_user_effective_groups eg JOIN auth.users u ON u.id=eg.user_id
        WHERE u.uid='rollout-person-3' AND eg.group_name='cloud:admin'`,
      ).toHaveLength(0);
      await db`UPDATE auth.users SET provider='local',admin=true WHERE uid='rollout-person-5'`;
      await db`UPDATE auth.users SET provider='ipa',admin=false WHERE uid='rollout-person-5'`;
      expect(
        await db`SELECT 1 FROM auth.ipa_user_effective_groups eg JOIN auth.users u ON u.id=eg.user_id
        WHERE u.uid='rollout-person-5' AND eg.group_name='cloud:admin'`,
      ).toHaveLength(0);
    } finally {
      await db.close();
      await database.drop();
    }
  }, 30_000);
});
