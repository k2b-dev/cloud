import { afterAll, beforeAll, expect, test } from "bun:test";
import { decryptValue, encryptValue } from "@k2b/cloud/services/settings/crypto";
import { SQL } from "bun";
import { createDisposableDatabase, databaseSuite } from "../../../../../../../scripts/fixtures/test-infra";
import { migrateAccountAdminSchema, migrateAccountAdmins } from "./account-admins";

databaseSuite()("account admin expansion beside last-release readers and writers", () => {
  let original: Awaited<ReturnType<typeof createDisposableDatabase>>;
  let copy: Awaited<ReturnType<typeof createDisposableDatabase>>;
  let db: SQL;
  const admins = (connection: SQL) => connection<{ uid: string }[]>`SELECT uid FROM auth.users
    WHERE profile='user' AND is_admin ORDER BY uid`;
  const legacyAdmins = (connection: SQL, groups: string[]) => connection<{ uid: string }[]>`SELECT u.uid FROM auth.users u
    WHERE u.profile='user' AND CASE WHEN u.provider='local' THEN u.admin ELSE EXISTS (
      SELECT 1 FROM auth.ipa_user_effective_groups eg WHERE eg.user_id=u.id AND eg.group_name=ANY(${connection.array(groups, "text")})) END
    ORDER BY u.uid`;
  let previous: { uid: string }[];

  beforeAll(async () => {
    original = await createDisposableDatabase("account_admins_old");
    const seed = new SQL(original.url);
    try {
      await seed.unsafe(`CREATE SCHEMA auth; CREATE SCHEMA settings; CREATE SCHEMA audit;
        CREATE TABLE auth.users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),uid text UNIQUE NOT NULL,
          provider text NOT NULL,source text NOT NULL,profile text NOT NULL,admin boolean NOT NULL DEFAULT false,
          emergency_admin boolean NOT NULL DEFAULT false,status text NOT NULL DEFAULT 'active',account_expires timestamptz,
          CHECK(NOT admin OR (provider='local' AND profile='user')));
        CREATE TABLE auth.ipa_user_effective_groups(user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
          group_name text NOT NULL,PRIMARY KEY(user_id,group_name));
        CREATE TABLE settings.entries(key text PRIMARY KEY,value text NOT NULL,updated_at timestamptz NOT NULL DEFAULT now(),updated_by uuid);
        CREATE TABLE settings.migrations(name text PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now());
        CREATE TABLE audit.events(action text,outcome text,target_type text,target_id text,metadata jsonb);
        INSERT INTO auth.users(uid,provider,source,profile,admin) VALUES
          ('local-admin','local','core','user',true),('ordinary','local','core','user',false),
          ('ipa-admin','ipa','freeipa','user',false),('nested-admin','ipa','freeipa','user',false),
          ('locked-admin','ipa','freeipa','user',false),('expired-admin','ipa','freeipa','user',false),
          ('ipa-guest','ipa','freeipa','guest',false);
        UPDATE auth.users SET status='locked' WHERE uid='locked-admin';
        UPDATE auth.users SET account_expires='2020-01-01T00:00:00Z' WHERE uid='expired-admin';
        INSERT INTO auth.ipa_user_effective_groups SELECT id,'directory-admins' FROM auth.users WHERE source='freeipa';`);
      await seed`INSERT INTO settings.entries(key,value) VALUES ('freeipa.groups.admin',${await encryptValue(["directory-admins"])})`;
      previous = await legacyAdmins(seed, ["directory-admins"]);
    } finally {
      await seed.close();
    }
    copy = await createDisposableDatabase("account_admins_copy", original.name);
    db = new SQL(copy.url);
  });
  afterAll(async () => {
    await db?.close();
    await copy?.drop();
    await original?.drop();
  });

  test("preserves every existing role, migrates guest claims, and serializes repeated starts", async () => {
    await Promise.all([migrateAccountAdmins(db), migrateAccountAdmins(db)]);
    expect(await admins(db)).toEqual(previous);
    expect(await legacyAdmins(db, ["cloud:admin"])).toEqual(previous);
    expect((await db`SELECT admin_claim,is_admin FROM auth.users WHERE uid='ipa-guest'`)[0]).toEqual({
      admin_claim: true,
      is_admin: false,
    });
    expect((await db`SELECT may_set_admin FROM auth.sources WHERE id='freeipa'`)[0]?.may_set_admin).toBe(true);
    const [mapping] = await db`SELECT value FROM settings.entries WHERE key='freeipa.admin_groups'`;
    expect(await decryptValue(mapping!.value)).toEqual(["directory-admins"]);
    const audit = await db<{ action: string }[]>`SELECT * FROM audit.events ORDER BY target_id,action`;
    expect(audit.filter((event) => event.action === "accounts.admin.migrated")).toHaveLength(previous.length);
    await migrateAccountAdmins(db);
    expect(await admins(db)).toEqual(previous);
    expect(await db<{ action: string }[]>`SELECT * FROM audit.events ORDER BY target_id,action`).toEqual(audit);
  });

  test("old local writes and new field writes agree, including guests and emergency recovery", async () => {
    await db`UPDATE auth.users SET admin=true WHERE uid='ordinary'`;
    expect((await db`SELECT admin_claim,is_admin FROM auth.users WHERE uid='ordinary'`)[0]).toEqual({ admin_claim: true, is_admin: true });
    await db`UPDATE auth.users SET is_admin=false WHERE uid='ordinary'`;
    expect((await db`SELECT admin,admin_claim FROM auth.users WHERE uid='ordinary'`)[0]).toEqual({ admin: false, admin_claim: false });
    await db`UPDATE auth.users SET profile='guest' WHERE uid='ordinary'`;
    expect((await db`SELECT admin,is_admin,admin_claim FROM auth.users WHERE uid='ordinary'`)[0]).toEqual({
      admin: false,
      is_admin: false,
      admin_claim: false,
    });
    await db`UPDATE auth.users SET source='core',provider='local',profile='user',admin=true WHERE uid='ipa-admin'`;
    expect((await db`SELECT is_admin,admin_claim FROM auth.users WHERE uid='ipa-admin'`)[0]).toEqual({ is_admin: true, admin_claim: true });
    expect(await legacyAdmins(db, ["cloud:admin"])).toEqual(await admins(db));
  });

  test("an old full sync cannot erase the compatibility population", async () => {
    await db.begin(async (tx) => {
      await tx`UPDATE auth.users SET admin=false WHERE provider='ipa'`;
      await tx`DELETE FROM auth.ipa_user_effective_groups WHERE user_id IN (SELECT id FROM auth.users WHERE provider='ipa')`;
      await tx`INSERT INTO auth.ipa_user_effective_groups SELECT id,'directory-admins' FROM auth.users WHERE provider='ipa'`;
    });
    expect(await legacyAdmins(db, ["cloud:admin"])).toEqual(await admins(db));
    await db`UPDATE auth.users SET is_admin=false WHERE uid='nested-admin'`;
    expect(await legacyAdmins(db, ["cloud:admin"])).toEqual(await admins(db));
    await db`DELETE FROM auth.users WHERE uid='locked-admin'`;
    expect(
      await db`SELECT 1 FROM auth.ipa_user_effective_groups eg LEFT JOIN auth.users u ON u.id=eg.user_id WHERE u.id IS NULL`,
    ).toHaveLength(0);
  });

  test("last-release settings writes and resets cannot restore directory-based authority", async () => {
    await expect(
      db`UPDATE settings.entries SET value=${await encryptValue(["other-admins"])} WHERE key='freeipa.groups.admin'`.execute(),
    ).rejects.toMatchObject({ errno: "23514" });
    await expect(db`DELETE FROM settings.entries WHERE key='freeipa.groups.admin'`.execute()).rejects.toMatchObject({ errno: "23514" });
    // An older version considers the new source key obsolete. Its cleanup must
    // not silently replace a custom mapping with the new release's default.
    await expect(db`DELETE FROM settings.entries WHERE key='freeipa.admin_groups'`.execute()).rejects.toMatchObject({ errno: "23514" });
  });

  test("ordinary source changes clear both fields and the previous observation", async () => {
    await db`UPDATE auth.users SET is_admin=true,admin_claim=true,admin_observed_at='2026-01-02T00:00:00Z',
      account_expires_observed_at='2026-01-03T00:00:00Z' WHERE uid='nested-admin'`;
    await db`UPDATE auth.users SET source='core',provider='local' WHERE uid='nested-admin'`;
    expect((await db`SELECT is_admin,admin_claim,admin_observed_at::text AS observed FROM auth.users WHERE uid='nested-admin'`)[0]).toEqual(
      { is_admin: false, admin_claim: false, observed: "-infinity" },
    );
    expect((await db`SELECT account_expires_observed_at::text AS observed FROM auth.users WHERE uid='nested-admin'`)[0]?.observed).toBe(
      "-infinity",
    );
  });

  test("an installation without FreeIPA administrators defaults its source switch off", async () => {
    const isolated = await createDisposableDatabase("account_admins_no_ipa", original.name);
    const local = new SQL(isolated.url);
    try {
      await local`DELETE FROM auth.users WHERE source='freeipa'`;
      await migrateAccountAdmins(local);
      expect((await local`SELECT may_set_admin FROM auth.sources WHERE id='freeipa'`)[0]?.may_set_admin).toBe(false);
      expect(await admins(local)).toEqual([{ uid: "local-admin" }]);
    } finally {
      await local.close();
      await isolated.drop();
    }
  });

  test("an existing empty compatibility group cannot gain members through the migration", async () => {
    const isolated = await createDisposableDatabase("account_admins_collision", original.name);
    const local = new SQL(isolated.url);
    try {
      await local`CREATE TABLE auth.groups(name text,cn text)`;
      await local`INSERT INTO auth.groups(name,cn) VALUES ('cloud:admin','reserved')`;
      await expect(migrateAccountAdmins(local)).rejects.toThrow("reserved compatibility group");
      expect(await local`SELECT 1 FROM settings.migrations WHERE name='account-admin-fields-v1'`).toHaveLength(0);
    } finally {
      await local.close();
      await isolated.drop();
    }
  });

  test("a phase-two failure preserves committed schema, local authority and legacy readers", async () => {
    const isolated = await createDisposableDatabase("account_admins_two_phase", original.name);
    const connection = new SQL(isolated.url);
    try {
      await migrateAccountAdminSchema(connection);
      await connection`UPDATE settings.entries SET value='unreadable' WHERE key='freeipa.groups.admin'`;
      await expect(migrateAccountAdmins(connection)).rejects.toThrow("freeipa.groups.admin is unreadable");
      expect(await legacyAdmins(connection, ["directory-admins"])).toEqual(previous);
      expect(await admins(connection)).toEqual([{ uid: "local-admin" }]);
      expect(await connection`SELECT 1 FROM settings.migrations WHERE name='account-admin-fields-v1'`).toHaveLength(0);
      expect(await connection`SELECT 1 FROM audit.events`).toHaveLength(0);
    } finally {
      await connection.close();
      await isolated.drop();
    }
  });

  test("an unreadable setting aborts the complete expansion", async () => {
    const old = new SQL(original.url);
    try {
      await old`UPDATE settings.entries SET value='unreadable' WHERE key='freeipa.groups.admin'`;
      await expect(migrateAccountAdmins(old)).rejects.toThrow("freeipa.groups.admin is unreadable");
      expect(
        await old`SELECT 1 FROM pg_attribute WHERE attrelid='auth.users'::regclass AND attname='is_admin' AND NOT attisdropped`,
      ).toHaveLength(0);
    } finally {
      await old.close();
    }
  });
});
