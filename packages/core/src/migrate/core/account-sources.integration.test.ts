import { afterAll, beforeAll, expect, test } from "bun:test";
import { SQL } from "bun";
import { createDisposableDatabase, databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { migrateAccountSources } from "./account-sources";

databaseSuite()("account source expansion on an old database copy", () => {
  let original: Awaited<ReturnType<typeof createDisposableDatabase>>;
  let copy: Awaited<ReturnType<typeof createDisposableDatabase>>;
  let db: SQL;
  const inventory = async (connection: SQL) => ({
    users:
      await connection`SELECT id, uid, provider, profile, auth_epoch, mail, given_name, sn, display_name, account_expires FROM auth.users ORDER BY uid`,
    groups: await connection`SELECT id, cn, provider, name, gid_number FROM auth.groups ORDER BY cn`,
    identities: await connection`SELECT * FROM auth.user_posix ORDER BY user_id`,
    parents: await connection`SELECT * FROM auth.group_groups_v2 ORDER BY parent_group_id, child_group_id`,
  });
  let before: Awaited<ReturnType<typeof inventory>>;

  beforeAll(async () => {
    original = await createDisposableDatabase("account_sources_old");
    const seed = new SQL(original.url);
    try {
      // The relevant pre-expansion schema, with the old constraints and defaults.
      await seed.unsafe(`CREATE SCHEMA auth;
        CREATE TABLE auth.users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), uid text NOT NULL UNIQUE,
          provider text NOT NULL CHECK(provider IN ('local','ipa')), profile text NOT NULL,
          auth_epoch bigint NOT NULL DEFAULT 0, admin boolean NOT NULL DEFAULT false, emergency_admin boolean NOT NULL DEFAULT false,
          mail text, given_name text NOT NULL DEFAULT '', sn text NOT NULL DEFAULT '', display_name text NOT NULL DEFAULT '',
          account_expires timestamptz,
          CHECK(NOT admin OR (provider='local' AND profile='user')));
        CREATE TABLE auth.groups (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), cn text NOT NULL UNIQUE,
          provider text NOT NULL DEFAULT 'ipa' CHECK(provider IN ('local','ipa')), name text NOT NULL, gid_number integer,
          description text, synced_at timestamptz NOT NULL DEFAULT now(),
          UNIQUE(provider,name));
        CREATE TABLE auth.user_ipa_data (user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
          ipa_entry_id text UNIQUE, locked_at timestamptz, synced_at timestamptz);
        CREATE TABLE auth.user_posix (user_id uuid PRIMARY KEY REFERENCES auth.users(id), managed_by text NOT NULL,
          uid_number integer, primary_gid_number integer);
        CREATE TABLE auth.group_groups_v2 (parent_group_id uuid REFERENCES auth.groups(id), child_group_id uuid REFERENCES auth.groups(id),
          PRIMARY KEY(parent_group_id,child_group_id));
        INSERT INTO auth.users(uid,provider,profile,mail,given_name,sn,display_name)
          SELECT 'person-'||n, CASE WHEN n<=290 THEN 'ipa' ELSE 'local' END,
            CASE WHEN n<=236 THEN 'user' ELSE 'guest' END, 'person-'||n||'@example.test', 'Example', 'Person '||n, 'Example Person '||n
          FROM generate_series(1,2292) n;
        INSERT INTO auth.user_ipa_data(user_id,ipa_entry_id,locked_at)
          SELECT id,'ipauniqueid:'||uid,CASE WHEN uid='person-1' THEN '2026-11-12T12:00:00.123456Z'::timestamptz END
          FROM auth.users WHERE provider='ipa';
        INSERT INTO auth.user_ipa_data(user_id,locked_at)
          SELECT id,'2026-11-12T12:00:00.123456Z'::timestamptz FROM auth.users WHERE uid='person-2292';
        INSERT INTO auth.user_posix SELECT id,'ipa',40000+row_number() OVER ()::integer,40000+row_number() OVER ()::integer
          FROM auth.users WHERE provider='ipa' OR uid IN (SELECT uid FROM auth.users WHERE provider='local' ORDER BY uid LIMIT 82);
        INSERT INTO auth.groups(cn,name,provider,gid_number)
          SELECT 'group-'||n,'group-'||n,'ipa',50000+n FROM generate_series(1,188) n;
        INSERT INTO auth.groups(cn,name,provider) VALUES('local:core-team','core-team','local');
        INSERT INTO auth.group_groups_v2
          SELECT p.id,c.id FROM auth.groups p CROSS JOIN auth.groups c
          WHERE p.name IN ('group-187','group-188') AND c.name IN (SELECT 'group-'||n FROM generate_series(1,83) n);`);
      before = await inventory(seed);
    } finally {
      await seed.close();
    }
    copy = await createDisposableDatabase("account_sources_copy", original.name);
    db = new SQL(copy.url);
  });
  afterAll(async () => {
    await db?.close();
    await copy?.drop();
    await original?.drop();
  });

  test("preserves identities and multi-parent groups, serializes upgrades and does no work on replay", async () => {
    const started = performance.now();
    await Promise.all([migrateAccountSources(db), migrateAccountSources(db)]);
    console.log(`account source migration, realistic copy (exclusive lock upper bound): ${Math.ceil(performance.now() - started)} ms`);
    expect(await inventory(db)).toEqual(before);
    expect(
      await db<
        { source: string; status: string; count: number }[]
      >`SELECT source,status,count(*)::integer AS count FROM auth.users GROUP BY source,status ORDER BY source,status`,
    ).toEqual([
      { source: "core", status: "active", count: 2001 },
      { source: "core", status: "locked", count: 1 },
      { source: "freeipa", status: "active", count: 289 },
      { source: "freeipa", status: "locked", count: 1 },
    ]);
    expect((await db`SELECT external_id FROM auth.users WHERE uid='person-1'`)[0]?.external_id).toBe("ipauniqueid:person-1");
    expect(await db`SELECT external_id FROM auth.users WHERE source='core' AND external_id IS NOT NULL`).toHaveLength(0);
    await migrateAccountSources(db);
    expect(await inventory(db)).toEqual(before);
    await db.begin(async (reader) => {
      await reader`LOCK TABLE auth.users,auth.groups IN ACCESS SHARE MODE`;
      // Replaying the migration must not wait for an ordinary reader's transaction.
      await migrateAccountSources(db);
    });
  });

  test("last-release inserts and updates coexist with source writers, including the old group default", async () => {
    // The local/users.ts and ipa/users.ts insert statements from the last release, with literal fixture values.
    await db`INSERT INTO auth.users(uid,provider,profile,mail,given_name,sn,display_name,admin,account_expires)
      VALUES('old-local','local','user','old-local@example.test','Old','Local','Old Local',false,NULL)`;
    await db`INSERT INTO auth.users(uid,provider,profile,admin,given_name,sn,display_name,mail,account_expires)
      VALUES('old-ipa','ipa','guest',false,'Old','IPA','Old IPA','old-ipa@example.test',NULL)
      ON CONFLICT(uid) DO UPDATE SET
        emergency_admin=(users.emergency_admin AND users.provider='ipa' AND users.profile='guest' AND true),
        provider='ipa',profile='guest',admin=false,given_name=EXCLUDED.given_name,sn=EXCLUDED.sn,
        display_name=EXCLUDED.display_name,mail=EXCLUDED.mail,account_expires=EXCLUDED.account_expires`;
    await db`INSERT INTO auth.users(uid,source,profile) VALUES('new-local','core','user'),('new-ipa','freeipa','guest')`;
    await db`UPDATE auth.users SET provider='ipa',profile='user',admin=false WHERE uid='old-local'`;
    await db`UPDATE auth.users SET source='freeipa',profile='user',admin=false WHERE uid='new-local'`;
    await db`INSERT INTO auth.groups(id,cn,provider,name,description,synced_at)
      VALUES(gen_random_uuid(),'old-group','local','old-group',NULL,now())`;
    await db`INSERT INTO auth.groups(cn,name,source) VALUES('new-group','new-group','core')`;
    await db`INSERT INTO auth.groups(cn,name) VALUES('old-default','old-default')`;
    await db`UPDATE auth.groups SET source='freeipa' WHERE name='new-group'`;
    await db`UPDATE auth.groups SET provider='ipa' WHERE name='old-group'`;
    expect(
      await db<{ source: string; provider: string }[]>`SELECT source,provider FROM auth.users WHERE uid IN ('old-local','new-local')`,
    ).toEqual([
      { source: "freeipa", provider: "ipa" },
      { source: "freeipa", provider: "ipa" },
    ]);
    expect((await db`SELECT source FROM auth.groups WHERE name='old-default'`)[0]?.source).toBe("freeipa");
    // The emergency endpoint's old ON CONFLICT branch must keep working, too.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await db`INSERT INTO auth.users(uid,provider,profile,admin,emergency_admin,given_name,sn,display_name)
        VALUES('admin','local','user',true,true,'Admin','','Admin')
        ON CONFLICT(uid) DO UPDATE SET provider='local',profile='user',admin=true`;
    }
    expect((await db`SELECT source,provider,admin FROM auth.users WHERE uid='admin'`)[0]).toEqual({
      source: "core",
      provider: "local",
      admin: true,
    });
    await db`UPDATE auth.users SET provider='local',profile='guest',admin=false WHERE uid='old-ipa'`;
    await db`UPDATE auth.users SET source='core',profile='guest',admin=false WHERE uid='new-ipa'`;
    expect(
      await db`SELECT id FROM auth.users WHERE NOT ((source='core' AND provider='local') OR (source='freeipa' AND provider='ipa'))`,
    ).toHaveLength(0);
  });

  test("rejects unknown status and inconsistent explicit writes without changing the row", async () => {
    await expect(
      db`INSERT INTO auth.users(uid,source,provider,profile) VALUES('conflict','core','ipa','user')`.execute(),
    ).rejects.toMatchObject({ errno: "23514" });
    await expect(db`UPDATE auth.users SET source='core',provider='unknown' WHERE uid='old-local'`.execute()).rejects.toMatchObject({
      errno: "23514",
    });
    await expect(db`UPDATE auth.users SET status='unknown' WHERE uid='old-local'`.execute()).rejects.toMatchObject({ errno: "23514" });
    await expect(db`UPDATE auth.groups SET status=NULL WHERE name='old-group'`.execute()).rejects.toMatchObject({ errno: "23514" });
    await expect(db`INSERT INTO auth.groups(cn,name,source) VALUES('unknown','unknown','unknown')`.execute()).rejects.toMatchObject({
      errno: "23514",
    });
  });

  test("old lock and mirror-binding SQL keep the account fields current", async () => {
    await db`INSERT INTO auth.user_ipa_data(user_id,ipa_entry_id,locked_at)
      SELECT id,'ipauniqueid:old-local','2026-12-01T10:00:00.123456Z'::timestamptz FROM auth.users WHERE uid='old-local'
      ON CONFLICT(user_id) DO UPDATE SET locked_at=EXCLUDED.locked_at`;
    expect((await db`SELECT source,external_id,status FROM auth.users WHERE uid='old-local'`)[0]).toEqual({
      source: "freeipa",
      external_id: "ipauniqueid:old-local",
      status: "locked",
    });
    // An old unlocked snapshot cannot erase a later lock (the last release's sync.ts CASE).
    await db`UPDATE auth.user_ipa_data SET locked_at=CASE WHEN locked_at>='2026-12-01T10:00:00.123455Z'::timestamptz THEN locked_at ELSE NULL END
      WHERE user_id=(SELECT id FROM auth.users WHERE uid='old-local')`;
    expect((await db`SELECT status FROM auth.users WHERE uid='old-local'`)[0]?.status).toBe("locked");
    await db`UPDATE auth.user_ipa_data SET locked_at=NULL WHERE user_id=(SELECT id FROM auth.users WHERE uid='old-local')`;
    expect((await db`SELECT status FROM auth.users WHERE uid='old-local'`)[0]?.status).toBe("active");
  });

  test("a busy old database times out without a partially installed migration", async () => {
    const old = new SQL(original.url);
    try {
      await old.begin(async (reader) => {
        await reader`LOCK TABLE auth.users IN ACCESS SHARE MODE`;
        await expect(migrateAccountSources(old)).rejects.toMatchObject({ errno: "55P03" });
        expect(
          await reader`SELECT 1 FROM pg_attribute WHERE attrelid='auth.users'::regclass AND attname='source' AND NOT attisdropped`,
        ).toHaveLength(0);
      });
      await migrateAccountSources(old);
      expect(await inventory(old)).toEqual(before);
    } finally {
      await old.close();
    }
  }, 15_000);
});
