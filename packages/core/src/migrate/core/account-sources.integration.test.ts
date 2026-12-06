import { afterAll, beforeAll, expect, test } from "bun:test";
import { SQL } from "bun";
import { createDisposableDatabase, createMigratedDatabase, databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { migrateAccountSources } from "./account-sources";
import { withoutRoomAccessBackfillEvents } from "./room-access-backfill";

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
    console.log(`account source migration, old-schema data copy without access triggers: ${Math.ceil(performance.now() - started)} ms`);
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

  test("a busy old database rolls the caller's bounded transaction back and can be retried", async () => {
    const old = new SQL(original.url);
    try {
      await old.begin(async (reader) => {
        await reader`LOCK TABLE auth.users IN ACCESS SHARE MODE`;
        await expect(
          old.begin(async (tx) => {
            await tx`SET LOCAL lock_timeout = '50ms'`.simple();
            await migrateAccountSources(tx);
          }),
        ).rejects.toMatchObject({ errno: "55P03" });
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

databaseSuite()("account source expansion with production access triggers", () => {
  let database: Awaited<ReturnType<typeof createMigratedDatabase>>;
  let db: SQL;
  beforeAll(async () => {
    database = await createMigratedDatabase("account_sources_triggers");
    db = new SQL(database.url);
    // Keep the installed access functions and group trigger, but reconstruct the pre-P2 columns.
    // Later administrator bridges require source too; remove them with the later schema.
    await db`TRUNCATE auth.users, auth.groups, auth.service_accounts CASCADE`.simple();
    await db`DROP TRIGGER account_source_handles ON auth.users;
      DROP TRIGGER account_source_handles ON auth.groups;
      DROP FUNCTION auth.account_source_handles();
      DROP TABLE auth.handle_reservations, auth.source_id_ranges, auth.source_names;
      ALTER TABLE auth.users DROP COLUMN source_observed_at;
      DROP TRIGGER account_source_compatibility ON auth.users;
      DROP TRIGGER account_source_compatibility ON auth.groups;
      DROP TRIGGER ipa_account_compatibility ON auth.user_ipa_data;
      DROP FUNCTION auth.account_source_compatibility();
      DROP FUNCTION auth.ipa_account_compatibility();
      DROP TRIGGER account_source_compatibility_admin ON auth.users;
      DROP TRIGGER account_admin_compatibility_projection ON auth.users;
      DROP TRIGGER account_admin_compatibility_projection_insert ON auth.users;
      DROP TRIGGER retain_account_admin_compatibility ON auth.ipa_user_effective_groups;
      DROP TRIGGER retain_account_admin_compatibility_insert ON auth.ipa_user_effective_groups;
      DROP TRIGGER retain_account_admin_compatibility_update ON auth.ipa_user_effective_groups;
      DROP FUNCTION auth.account_source_compatibility_admin();
      DROP FUNCTION auth.account_admin_compatibility_projection();
      DROP FUNCTION auth.retain_account_admin_compatibility();
      ALTER TABLE auth.users DROP COLUMN is_admin CASCADE, DROP COLUMN admin_claim, DROP COLUMN admin_observed_at;
      ALTER TABLE auth.users DROP COLUMN source CASCADE, DROP COLUMN external_id CASCADE,
        DROP COLUMN status CASCADE, DROP COLUMN status_observed_at;
      ALTER TABLE auth.groups DROP COLUMN source CASCADE, DROP COLUMN external_id CASCADE, DROP COLUMN status CASCADE;
      ALTER TABLE auth.groups ALTER COLUMN provider SET DEFAULT 'ipa';
      CREATE OR REPLACE TRIGGER room_account_changed AFTER UPDATE OF auth_epoch, account_expires, provider, profile, admin OR DELETE ON auth.users
        FOR EACH ROW EXECUTE FUNCTION auth.enqueue_identity_access_changed();
      INSERT INTO auth.users(uid,provider,profile)
        SELECT 'person-'||n,CASE WHEN n<=290 THEN 'ipa' ELSE 'local' END,
          CASE WHEN n<=236 THEN 'user' ELSE 'guest' END FROM generate_series(1,2292) n;
      INSERT INTO auth.groups(cn,name,provider)
        SELECT 'group-'||n,'group-'||n,'ipa' FROM generate_series(1,188) n;
      INSERT INTO auth.groups(cn,name,provider) VALUES('local:core-team','core-team','local');
      INSERT INTO auth.user_ipa_data(user_id,ipa_entry_id,locked_at)
        SELECT id,'ipauniqueid:'||uid,CASE WHEN uid='person-1' THEN '2026-11-12T12:00:00Z'::timestamptz END
        FROM auth.users WHERE provider='ipa';
      INSERT INTO auth.user_posix(user_id,managed_by,uid_number,primary_gid_number)
        SELECT id,'ipa',40000+row_number() OVER ()::integer,40000+row_number() OVER ()::integer
        FROM auth.users WHERE provider='ipa' OR uid IN (SELECT uid FROM auth.users WHERE provider='local' ORDER BY uid LIMIT 82);
      INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id)
        SELECT p.id,c.id FROM auth.groups p CROSS JOIN auth.groups c
        WHERE p.name IN ('group-187','group-188') AND c.name IN (SELECT 'group-'||n FROM generate_series(1,83) n);
      INSERT INTO auth.user_groups_v2(user_id,group_id)
        SELECT u.id,g.id FROM auth.users u CROSS JOIN auth.groups g
        WHERE u.provider='ipa' AND g.name IN (SELECT 'group-'||n FROM generate_series(1,10) n);
      INSERT INTO auth.ipa_user_effective_groups(user_id,group_name)
        SELECT ug.user_id,g.name FROM auth.user_groups_v2 ug JOIN auth.groups g ON g.id=ug.group_id;
      INSERT INTO auth.service_accounts(name,kind) SELECT 'service-'||n,'standalone' FROM generate_series(1,300) n;
      DELETE FROM events.outbox;
    `.simple();
  }, 120_000);
  afterAll(async () => {
    await db?.close();
    await database?.drop();
  });

  test("backfills a complete installation without access fanout and restores the group trigger", async () => {
    const inventory = async () => ({
      users: await db`SELECT id,uid,provider,profile FROM auth.users ORDER BY uid`,
      groups: await db`SELECT id,cn,name,provider FROM auth.groups ORDER BY cn`,
      identities: await db`SELECT * FROM auth.user_posix ORDER BY user_id`,
      parents: await db`SELECT * FROM auth.group_groups_v2 ORDER BY parent_group_id,child_group_id`,
      members: await db`SELECT * FROM auth.user_groups_v2 ORDER BY user_id,group_id`,
    });
    const before = await inventory();
    const started = performance.now();
    await migrateAccountSources(db);
    console.log(
      `account source migration, full access triggers, 2292 users, 189 groups, 300 service accounts: ${Math.ceil(performance.now() - started)} ms`,
    );
    expect(await inventory()).toEqual(before);
    expect(await db`SELECT id FROM events.outbox`).toHaveLength(0);
    expect(
      (await db`SELECT tgenabled FROM pg_trigger WHERE tgrelid='auth.groups'::regclass AND tgname='room_access_changed'`)[0]?.tgenabled,
    ).toBe("O");
    await db`UPDATE auth.groups SET description='changed' WHERE name='group-1'`;
    expect(await db`SELECT id FROM events.outbox`).not.toHaveLength(0);
  });

  test.each(["ENABLE ALWAYS", "ENABLE REPLICA", "DISABLE"])("backfill preserves trigger mode %s and rolls back a failure", async (mode) => {
    await db.unsafe(`ALTER TABLE auth.groups ${mode} TRIGGER room_access_changed`).simple();
    const state = async () =>
      (await db`SELECT tgenabled FROM pg_trigger WHERE tgrelid='auth.groups'::regclass AND tgname='room_access_changed'`)[0]?.tgenabled;
    const before = await state();
    await db.begin(async (tx) => {
      await tx`LOCK TABLE auth.groups IN ACCESS EXCLUSIVE MODE`;
      await withoutRoomAccessBackfillEvents(tx, "auth.groups", () => tx`UPDATE auth.groups SET description='backfill'`);
    });
    expect(await state()).toBe(before);
    await expect(
      db.begin(async (tx) => {
        await tx`LOCK TABLE auth.groups IN ACCESS EXCLUSIVE MODE`;
        await withoutRoomAccessBackfillEvents(tx, "auth.groups", async () => {
          throw new Error("backfill failed");
        });
      }),
    ).rejects.toThrow("backfill failed");
    expect(await state()).toBe(before);
    await db`ALTER TABLE auth.groups ENABLE TRIGGER room_access_changed`.simple();
  });
});
