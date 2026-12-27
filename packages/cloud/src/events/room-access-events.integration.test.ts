import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { SQL } from "bun";
import { migrate as auth } from "../../../../apps/cloud/services/core/src/migrate/core/auth";
import { migrate as events } from "../../../../apps/cloud/services/core/src/migrate/core/events";
import { migrate } from "../../../../apps/cloud/services/core/src/migrate/core/room-access-events";
import { migrate as settings } from "../../../../apps/cloud/services/core/src/migrate/core/settings";
import { databaseSuite, useFreshDatabase } from "../../../../scripts/fixtures/test-infra";
import { sharedWorkstationIdleSeconds } from "../services/session/shared-workstation";
import * as settingService from "../services/settings";
import { lockSettingChanges, resetChangedSettings, writeKey } from "../services/settings/store";
import { scheduleSessionIdleAccessChanged } from "./app-access";
import { liveOutbox } from "./live-delivery";

databaseSuite()("room access sources use Core's transactional live outbox", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  const user = crypto.randomUUID();
  const group = crypto.randomUUID();
  const parent = crypto.randomUUID();
  const account = crypto.randomUUID();
  const kid = crypto.randomUUID();
  const sid = crypto.randomUUID();
  beforeAll(async () => {
    database = await useFreshDatabase("room_access");
    await auth();
    await settings();
    await events();
    await migrate();
    await sql`INSERT INTO auth.users(id, uid, provider, profile) VALUES (${user}::uuid, ${user}, 'local', 'user')`;
    await sql`INSERT INTO auth.signing_keys(purpose, state, kid, public_jwk, encrypted_private_jwk, encryption_key_id, activate_at, activated_at, sign_until, verify_until)
      VALUES ('session', 'active', ${kid}, '{}', 'test', 'test', now(), now(), now() + interval '1 day', now() + interval '2 days')`;
    await sql`INSERT INTO auth.session_families(sid, user_id, auth_epoch, signing_kid, expires_at)
      VALUES (${sid}::uuid, ${user}::uuid, 0, ${kid}, now() + interval '1 day')`;
  });
  afterAll(async () => {
    await database?.drop();
  });
  test("idle deadline seeding uses its single supplied connection and durable policy defaults", async () => {
    const pool = new SQL(database.url, { max: 1, connectionTimeout: 5 });
    const globalRead = spyOn(settingService, "get").mockImplementation(async () => {
      throw new Error("Migration must read policy on its transaction, without the global cache");
    });
    try {
      await pool`DELETE FROM settings.migrations WHERE name = 'room-idle-deadlines-v1'`;
      await migrate(pool);
      expect(await pool`SELECT name FROM settings.migrations WHERE name = 'room-idle-deadlines-v1'`).toHaveLength(1);
      await migrate(pool);
      expect(globalRead).not.toHaveBeenCalled();
    } finally {
      globalRead.mockRestore();
      await pool.close();
    }
  });
  const due = () => sql<{ payload: { d: { type: string } } }[]>`SELECT payload FROM events.outbox
    WHERE app_id = 'core' AND kind = 'live' AND next_attempt_at <= clock_timestamp()`;
  const clear = () => sql`DELETE FROM events.outbox`;
  for (const authenticatedOnly of [true, false])
    test(`group-free grants notify people on restriction and removal (authenticated: ${authenticatedOnly})`, async () => {
      const guest = crypto.randomUUID();
      const access = crypto.randomUUID();
      await sql`INSERT INTO auth.users(id, uid, provider, profile) VALUES (${guest}::uuid, ${guest}, 'local', 'guest')`;
      try {
        await sql`INSERT INTO auth.access(id, authenticated_only, permission) VALUES (${access}::uuid, ${authenticatedOnly}, 'read')`;
        for (const change of [
          () => sql`UPDATE auth.access SET permission = 'none' WHERE id = ${access}::uuid`,
          () => sql`DELETE FROM auth.access WHERE id = ${access}::uuid`,
        ]) {
          await clear();
          await change();
          const hints = await sql<{ user_id: string }[]>`SELECT DISTINCT payload->'d'->>'userId' AS user_id
            FROM events.outbox WHERE payload->'d'->>'type' = 'identity.access.changed'
              AND payload->'d'->>'userId' IS NOT NULL`;
          expect(hints.map((row) => row.user_id).sort()).toEqual([user, guest].sort());
        }
      } finally {
        await sql`DELETE FROM auth.access WHERE id = ${access}::uuid`;
        await sql`DELETE FROM auth.users WHERE id = ${guest}::uuid`;
      }
    });
  // Empty/no-op writes must never fan out authentication work.
  for (const [table, column] of [
    ["user_groups_v2", "user_id"],
    ["ipa_user_effective_groups", "group_name"],
    ["group_groups_v2", "parent_group_id"],
    ["group_manager_users_v2", "user_id"],
    ["group_manager_groups_v2", "group_id"],
    ["groups", "name"],
    ["access", "permission"],
    ["service_accounts", "status"],
    ["service_account_groups", "group_id"],
    ["group_manager_service_accounts", "group_id"],
    ["service_account_credentials", "status"],
    ["user_ipa_data", "locked_at"],
    ["users", "auth_epoch"],
    ["session_families", "revoked_at"],
    ["session_families", "legal_pending"],
    ["legal_acceptances", "user_id"],
    ["signing_keys", "verify_until"],
  ])
    test(`${table} no-op mutations publish no invalidation`, async () => {
      await clear();
      await sql.unsafe(`UPDATE auth.${table} SET ${column} = ${column}`);
      expect(await due()).toHaveLength(0);
    });
  test("real source mutations publish scoped identity invalidations", async () => {
    await sql`INSERT INTO auth.groups(id, cn, name, provider) VALUES (${group}::uuid, 'room-group', 'room-group', 'local'), (${parent}::uuid, 'room-parent', 'room-parent', 'local')`;
    await sql`INSERT INTO auth.service_accounts(id, name, kind) VALUES (${account}::uuid, 'room-service', 'standalone')`;
    const changes: Array<[string, () => Promise<unknown>]> = [
      ["membership", async () => await sql`INSERT INTO auth.user_groups_v2(user_id, group_id) VALUES (${user}::uuid, ${group}::uuid)`],
      [
        "directory membership",
        async () => await sql`INSERT INTO auth.ipa_user_effective_groups(user_id, group_name) VALUES (${user}::uuid, 'room-directory')`,
      ],
      [
        "group hierarchy",
        async () => await sql`INSERT INTO auth.group_groups_v2(parent_group_id, child_group_id) VALUES (${parent}::uuid, ${group}::uuid)`,
      ],
      [
        "user manager",
        async () => await sql`INSERT INTO auth.group_manager_users_v2(group_id, user_id) VALUES (${group}::uuid, ${user}::uuid)`,
      ],
      [
        "group manager",
        async () =>
          await sql`INSERT INTO auth.group_manager_groups_v2(group_id, manager_group_id) VALUES (${parent}::uuid, ${group}::uuid)`,
      ],
      ["group", async () => await sql`UPDATE auth.groups SET name = 'room-renamed' WHERE id = ${group}::uuid`],
      ["grant", async () => await sql`INSERT INTO auth.access(user_id, permission) VALUES (${user}::uuid, 'read')`],
      ["service account", async () => await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${account}::uuid`],
      [
        "service membership",
        async () =>
          await sql`INSERT INTO auth.service_account_groups(service_account_id, group_id) VALUES (${account}::uuid, ${group}::uuid)`,
      ],
      [
        "service manager",
        async () =>
          await sql`INSERT INTO auth.group_manager_service_accounts(service_account_id, group_id) VALUES (${account}::uuid, ${group}::uuid)`,
      ],
      [
        "credential",
        async () =>
          await sql`INSERT INTO auth.service_account_credentials(service_account_id, name, token_prefix, secret_hash) VALUES (${account}::uuid, 'room', 'room-prefix', 'hash')`,
      ],
      ["epoch", async () => await sql`UPDATE auth.users SET auth_epoch = auth_epoch + 1 WHERE id = ${user}::uuid`],
      [
        "session",
        async () => await sql`UPDATE auth.session_families SET expires_at = expires_at + interval '1 minute' WHERE sid = ${sid}::uuid`,
      ],
      ["pending consent", async () => await sql`UPDATE auth.session_families SET legal_pending = true WHERE sid = ${sid}::uuid`],
      [
        "consent acceptance",
        async () =>
          await sql`INSERT INTO auth.legal_acceptances(user_id, session_id, document_version, documents)
          VALUES (${user}::uuid, ${sid}::uuid, 'fixture', '[]'::jsonb)`,
      ],
      ["consent removal", async () => await sql`DELETE FROM auth.legal_acceptances WHERE user_id = ${user}::uuid`],
    ];
    for (const [name, mutate] of changes) {
      await clear();
      await mutate();
      const rows = await due();
      expect(rows.length, name).toBeGreaterThan(0);
      for (const row of rows) expect(row.payload.d).toMatchObject({ type: "identity.access.changed" });
    }
  });
  test("account status and source changes publish; observation-only updates and repeated status do not", async () => {
    for (const status of ["locked", "removed", "active"]) {
      await clear();
      await sql`UPDATE auth.users SET status=${status} WHERE id=${user}::uuid`;
      expect(await due()).toHaveLength(1);
      await clear();
      await sql`UPDATE auth.users SET status=${status},status_observed_at='2026-11-12T12:00:00Z' WHERE id=${user}::uuid`;
      expect(await due()).toHaveLength(0);
    }
    await sql`UPDATE auth.users SET source='freeipa' WHERE id=${user}::uuid`;
    expect(await due()).toHaveLength(1);
    await clear();
    await sql`UPDATE auth.users SET source='core' WHERE id=${user}::uuid`;
    expect(await due()).toHaveLength(1);
    await clear();
  });
  test("signer extension and repeated directory lock writes emit nothing; revocation does", async () => {
    await clear();
    await sql`UPDATE auth.signing_keys SET verify_until = verify_until + interval '1 day' WHERE kid = ${kid}`;
    await sql`INSERT INTO auth.user_ipa_data(user_id) VALUES (${user}::uuid)`;
    await sql`UPDATE auth.user_ipa_data SET locked_at = NULL WHERE user_id = ${user}::uuid`;
    expect(await due()).toHaveLength(0);
    await sql`UPDATE auth.user_ipa_data SET locked_at = '2026-11-12T12:00:00Z' WHERE user_id = ${user}::uuid`;
    expect(await due()).toHaveLength(1);
    await clear();
    await sql`UPDATE auth.user_ipa_data SET locked_at = locked_at WHERE user_id = ${user}::uuid`;
    expect(await due()).toHaveLength(0);
    await sql`UPDATE auth.signing_keys SET state = 'retired', retired_at = now() WHERE kid = ${kid}`;
    expect(await due()).toHaveLength(1);
    await sql`DELETE FROM auth.user_ipa_data WHERE user_id = ${user}::uuid`;
  });
  for (const key of [
    "freeipa.groups.admin",
    "user.session.shared_workstation_idle_minutes",
    "user.category.login.enabled",
    "user.category.guest.enabled",
    "user.category.freeipa.enabled",
  ])
    test(`${key} changes publish an identity invalidation`, async () => {
      await clear();
      await sql`INSERT INTO settings.entries(key, value) VALUES (${key}, 'test') ON CONFLICT(key) DO UPDATE SET value = EXCLUDED.value`;
      expect(await due()).toHaveLength(1);
    });
  test("committed changes coalesce; rolled-back directory locks publish nothing", async () => {
    await clear();
    await sql.begin(async (tx) => {
      await tx`INSERT INTO auth.user_ipa_data(user_id, locked_at) VALUES (${user}::uuid, now())`;
      await tx`UPDATE auth.users SET auth_epoch = auth_epoch + 1 WHERE id = ${user}::uuid`;
    });
    expect(await due()).toHaveLength(1);
    await clear();
    await expect(
      sql.begin(async (tx) => {
        await tx`DELETE FROM auth.user_ipa_data WHERE user_id = ${user}::uuid`;
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(await due()).toHaveLength(0);
  });
  test("profile edits, credential-use accounting and session input emit no immediate invalidations", async () => {
    await clear();
    await sql`UPDATE auth.users SET display_name = 'Room tester' WHERE id = ${user}::uuid`;
    await sql`UPDATE auth.session_families SET last_input_at = now() WHERE sid = ${sid}::uuid`;
    await sql`UPDATE auth.service_account_credentials SET last_used_at = now()`;
    expect(await due()).toHaveLength(0);
  });
  test("account and session expiry publish once when due, renewal replaces their deadlines", async () => {
    await clear();
    await sql`UPDATE auth.users SET account_expires = now() + interval '1 day' WHERE id = ${user}::uuid`;
    await sql`UPDATE auth.session_families SET expires_at = now() + interval '2 days' WHERE sid = ${sid}::uuid`;
    const published: string[] = [];
    const outbox = liveOutbox("core", async (row) => {
      published.push(row.ordering_key);
    });
    await outbox.reconcile();
    expect(published.sort()).toEqual([`identity.access:${user}`, `identity.access:${sid}`].sort());
    const deadlines = () => sql`SELECT ordering_key FROM events.outbox ORDER BY ordering_key`;
    expect(await deadlines()).toHaveLength(2);
    await sql`UPDATE auth.users SET account_expires = now() + interval '3 days' WHERE id = ${user}::uuid`;
    await outbox.reconcile();
    expect(await deadlines()).toHaveLength(2);
    // A future first delivery must wait too, independently of the rollout-compatible retry marker.
    await sql`UPDATE events.outbox SET attempts = 0`;
    expect(await outbox.reconcile()).toBe(0);
    await sql`UPDATE events.outbox SET next_attempt_at = now() - interval '1 second'`;
    expect(await outbox.reconcile()).toBe(2);
    expect(published.filter((key) => key.startsWith("identity.deadline."))).toHaveLength(2);
    expect(await outbox.reconcile()).toBe(0);
    await outbox.stop();
  });
  test("the expiry of a person is also announced for each account of theirs with rights of its own", async () => {
    const person = crypto.randomUUID();
    const [early, late] = [crypto.randomUUID(), crypto.randomUUID()];
    const addAccount = (id: string, db: SQL = sql) =>
      db`INSERT INTO auth.service_accounts(id, name, owned_by_user_id, account_access) VALUES (${id}::uuid, 'Backup', ${person}::uuid, 'own')`;
    const setExpiry = (days: number | null) =>
      sql`UPDATE auth.users SET account_expires = now() + ${days}::int * interval '1 day' WHERE id = ${person}::uuid`;
    /** The accounts with a waiting event, and whether it waits for exactly the date of the person. */
    const waiting = async () => {
      const rows = await sql<{ id: string; exact: boolean }[]>`SELECT o.payload->'d'->>'serviceAccountId' AS id,
          o.next_attempt_at = (SELECT account_expires FROM auth.users WHERE id = ${person}::uuid) AS exact
        FROM events.outbox o WHERE o.ordering_key LIKE 'identity.deadline.service-account:%'`;
      expect(rows.every((row) => row.exact)).toBe(true);
      return rows.map((row) => row.id).sort();
    };
    await sql`INSERT INTO auth.users(id, uid, provider, profile) VALUES (${person}::uuid, ${person}, 'local', 'user')`;
    await sql`INSERT INTO auth.service_accounts(name, kind, delegated_user_id) VALUES ('Personal keys', 'user_delegated', ${person}::uuid)`;
    await addAccount(early);
    await clear();
    expect(await waiting()).toEqual([]);
    await setExpiry(1);
    expect(await waiting()).toEqual([early]);
    // An account that comes after the date learns it too.
    await addAccount(late);
    expect(await waiting()).toEqual([early, late].sort());
    await setExpiry(3);
    expect(await waiting()).toEqual([early, late].sort());
    await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${late}::uuid`;
    expect(await waiting()).toEqual([early, late].sort());
    await sql`DELETE FROM auth.service_accounts WHERE id = ${late}::uuid`;
    expect(await waiting()).toEqual([early]);
    await setExpiry(null);
    expect(await waiting()).toEqual([]);

    // The date changes while an account is being created: the change waits and then finds the account.
    let moved: Promise<unknown> | undefined;
    await sql.begin(async (tx) => {
      await addAccount(late, tx);
      const [backend] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      moved = setExpiry(2).execute();
      const limit = Date.now() + 5_000;
      for (;;) {
        const [state] = await sql<{ blocked: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
          WHERE ${backend?.pid ?? 0}::int = ANY(pg_blocking_pids(pid))) AS blocked`;
        if (state?.blocked) break;
        if (Date.now() > limit) throw new Error("The change of the date does not wait for the new account");
        await Bun.sleep(5);
      }
    });
    await moved;
    expect(await waiting()).toEqual([early, late].sort());
    await sql`DELETE FROM auth.users WHERE id = ${person}::uuid`;
    expect(await waiting()).toEqual([]);
    await clear();
  });
  test("idle renewal replaces one durable deadline without an access poll", async () => {
    await clear();
    await sql`UPDATE auth.session_families SET last_input_at = clock_timestamp() - interval '20 seconds' WHERE sid = ${sid}::uuid`;
    await sql.begin((tx) => scheduleSessionIdleAccessChanged(tx, sid, 60));
    await sql.begin((tx) => scheduleSessionIdleAccessChanged(tx, sid, 120));
    const rows = await sql<
      { remaining: number }[]
    >`SELECT extract(epoch FROM next_attempt_at - clock_timestamp())::float8 AS remaining FROM events.outbox`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.remaining).toBeGreaterThan(90);
    expect(rows[0]!.remaining).toBeLessThanOrEqual(100);
    const [exact] = await sql<{ anchored: boolean }[]>`SELECT o.next_attempt_at = sf.last_input_at + interval '120 seconds' AS anchored
      FROM events.outbox o JOIN auth.session_families sf ON sf.sid = ${sid}::uuid`;
    expect(exact?.anchored).toBe(true);
    expect(await due()).toHaveLength(0);
    await sql`UPDATE events.outbox SET next_attempt_at = now() - interval '1 second'`;
    expect((await due())[0]?.payload.d.type).toBe("identity.access.changed");
  });
  test("restarting the migration does not duplicate deadlines", async () => {
    const before = await sql`SELECT id FROM events.outbox ORDER BY seq`;
    await migrate();
    expect(await sql`SELECT id FROM events.outbox ORDER BY seq`).toEqual(before);
  });
  test("changing the idle policy reschedules existing families once at the source", async () => {
    await clear();
    await sql`UPDATE auth.session_families SET last_input_at = clock_timestamp() WHERE sid = ${sid}::uuid`;
    await sql.begin((tx) =>
      resetChangedSettings(tx, "user.session.shared_workstation_idle_minutes", 20, undefined, { value: 10, stored: "readable" }),
    );
    const rows = await sql<
      { anchored: boolean; payload: { d: { userId: string; sid: string } } }[]
    >`SELECT o.next_attempt_at = sf.last_input_at + interval '20 minutes' AS anchored, o.payload
      FROM events.outbox o JOIN auth.session_families sf ON o.ordering_key = 'identity.deadline.idle:' || sf.sid::text WHERE sf.sid = ${sid}::uuid`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.anchored).toBe(true);
    expect(rows[0]!.payload.d).toMatchObject({ userId: user, sid });
  });
  test("input racing a policy change schedules from the committed policy", async () => {
    await clear();
    const key = "user.session.shared_workstation_idle_minutes";
    const policyLocked = Promise.withResolvers<void>();
    const releasePolicy = Promise.withResolvers<void>();
    const writer = sql.begin(async (tx) => {
      await lockSettingChanges(tx, key);
      policyLocked.resolve();
      await releasePolicy.promise;
      await writeKey(key, 20, tx, { replaceUnreadable: true });
    });
    await policyLocked.promise;
    const inputStarted = Promise.withResolvers<void>();
    const input = sql.begin(async (tx) => {
      inputStarted.resolve();
      const timeoutSeconds = await sharedWorkstationIdleSeconds(tx);
      await tx`UPDATE auth.session_families SET last_input_at = clock_timestamp() WHERE sid = ${sid}::uuid`;
      await scheduleSessionIdleAccessChanged(tx, sid, timeoutSeconds);
      return timeoutSeconds;
    });
    await inputStarted.promise;
    releasePolicy.resolve();
    await writer;
    expect(await input).toBe(1_200);
    const [row] = await sql<{ anchored: boolean }[]>`SELECT o.next_attempt_at = sf.last_input_at + interval '20 minutes' AS anchored
      FROM events.outbox o JOIN auth.session_families sf ON o.ordering_key = 'identity.deadline.idle:' || sf.sid::text WHERE sf.sid = ${sid}::uuid`;
    expect(row?.anchored).toBe(true);
  });
  test("concurrent input updates retain one idle deadline; deleting a family cancels it", async () => {
    await clear();
    await Promise.all([60, 120, 180].map((seconds) => sql.begin((tx) => scheduleSessionIdleAccessChanged(tx, sid, seconds))));
    expect(await sql`SELECT id FROM events.outbox`).toHaveLength(1);
    await sql`DELETE FROM auth.session_families WHERE sid = ${sid}::uuid`;
    expect(await sql`SELECT id FROM events.outbox WHERE ordering_key LIKE 'identity.deadline.%'`).toHaveLength(0);
    expect(await due()).toHaveLength(1);
  });
});
