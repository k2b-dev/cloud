import { afterAll, afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { freeipa } from "../../server/services";
import { switchSourceOwner } from "../account-source/owner";
import { lockAdmins, withAdminTransaction } from "../accounts/admin-guard";
import * as settings from "../settings";
import { preserveTestSettings } from "../settings/settings.test-fixture";
import * as groups from "./groups";
import { add as addIpaGroup } from "./groups";
import { syncFromIpa, syncUser } from "./sync";

// A full sync reconciles every FreeIPA account in the database, so this suite owns its database.
if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("ipa_identity");
  afterAll(() => database.drop());
}
await import("../../../../../scripts/fixtures/authorization-preload");

const config = {
  "freeipa.enable": true,
  "freeipa.url": "ipa.example.test",
  "freeipa.service_user": "example",
  "freeipa.service_password": "fictional",
  "freeipa.admin_groups": ["admins"],
  "freeipa.groups.base_sync": ["cloud"],
  "freeipa.groups.base_ipa_realm": ["people"],
  "freeipa.user_match_mode": "ignore",
  "freeipa.account_transition_policy": "demote_to_local",
  "freeipa.sync_guard.max_user_change_percent": 100,
  "freeipa.sync_guard.max_group_deletion_percent": 20,
};

type Entry = { uid: string; mail: string; entry: string | null; locked?: boolean; expires?: string };

suiteFor(
  "database",
  "valkey",
  "nats",
)("FreeIPA sync account identity", () => {
  preserveTestSettings(Object.keys(config));
  let directory: Entry[] = [];
  let teams: Record<string, string[]> = {};
  let teamEntries: Record<string, string> = {};
  let rpc: ReturnType<typeof spyOn<typeof freeipa.client, "call">>;
  let ipaSession: ReturnType<typeof spyOn<typeof freeipa.session, "getServiceSession">>;
  const list = (result: unknown) => ({ id: 0, error: null, result: { truncated: false, result } });
  const record = (user: Entry) => ({
    uid: [user.uid],
    givenname: ["Example"],
    sn: ["Person"],
    mail: [user.mail],
    nsaccountlock: user.locked === true,
    ...(user.expires ? { krbprincipalexpiration: [user.expires] } : {}),
    ...(user.entry ? { ipauniqueid: [user.entry] } : {}),
  });
  const insertAccount = async (uid: string, provider: "ipa" | "local", mail: string) =>
    (
      await sql<{ id: string }[]>`
        INSERT INTO auth.users (uid, provider, profile, given_name, sn, display_name, mail)
        VALUES (${uid}, ${provider}, 'user', 'Example', 'Person', ${uid}, ${mail})
        RETURNING id
      `
    )[0]!.id;
  const groupsOf = async (userId: string) =>
    (
      await sql<{ name: string }[]>`
        SELECT g.name FROM auth.user_groups_v2 ug JOIN auth.groups g ON g.id = ug.group_id
        WHERE ug.user_id = ${userId}::uuid ORDER BY g.name
      `
    ).map((row) => row.name);
  const account = async (uid: string) =>
    (
      await sql<{ id: string; provider: string; mail: string | null; ipa_entry_id: string | null }[]>`
        SELECT u.id, u.provider, u.mail, ui.ipa_entry_id
        FROM auth.users u LEFT JOIN auth.user_ipa_data ui ON ui.user_id = u.id
        WHERE u.uid = ${uid}
      `
    )[0];

  beforeEach(async () => {
    setSystemTime(new Date("2030-01-02T03:04:05Z"));
    directory = [];
    teams = {};
    teamEntries = {};
    await sql`UPDATE auth.sources SET may_set_admin=false WHERE id='freeipa'`;
    for (const [key, value] of Object.entries(config)) await settings.set(key, value);
    ipaSession = spyOn(freeipa.session, "getServiceSession").mockResolvedValue("fictional-session");
    rpc = spyOn(freeipa.client, "call").mockImplementation(async ({ method, args }) => {
      const uids = directory.map((user) => user.uid);
      if (method === "user_find") return list(directory.map(record));
      if (method === "group_find")
        return list([
          { cn: ["cloud"], ipauniqueid: ["group-cloud"], member_user: uids },
          { cn: ["people"], member_user: uids },
          ...Object.entries(teams).map(([cn, members]) => ({
            cn: [cn],
            member_user: members,
            ...(teamEntries[cn] ? { ipauniqueid: [teamEntries[cn]] } : {}),
          })),
        ]);
      if (method === "user_show") {
        const user = directory.find((entry) => entry.uid === args?.[0]);
        if (user) return { id: 0, error: null, result: { result: record(user) } };
      }
      throw new Error(`Unexpected FreeIPA call ${method}`);
    });
  });
  afterEach(async () => {
    setSystemTime();
    rpc.mockRestore();
    ipaSession.mockRestore();
    await sql`DELETE FROM auth.users`;
    await sql`DELETE FROM auth.groups WHERE provider = 'ipa'`;
  });

  test("the account-and-group full-sync transaction does not hold the global administrator lock", async () => {
    directory = [{ uid: "sync-lock", mail: "sync-lock@example.test", entry: "entry-sync-lock" }];
    let at = Date.now();
    let checkpoints = 0;
    const clock = spyOn(Date, "now").mockImplementation(() => {
      at += 31000;
      return at;
    });
    try {
      await syncFromIpa({
        heartbeat: async () => {
          await sql.begin(async (tx) => {
            const [row] = await tx<
              { available: boolean }[]
            >`SELECT pg_try_advisory_xact_lock(hashtextextended('core.auth.admins',0)) AS available`;
            expect(row?.available).toBe(true);
          });
          checkpoints++;
        },
      });
    } finally {
      clock.mockRestore();
    }
    expect(checkpoints).toBeGreaterThan(3);
  });
  test("a successful full sync waits for its durable group freshness evidence", async () => {
    directory = [{ uid: "freshness", mail: "freshness@example.test", entry: "entry-freshness" }];
    await sql.unsafe(`CREATE FUNCTION logging.test_hold_completion() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.source='auth:ipa:sync' AND NEW.message='Sync complete' THEN PERFORM pg_advisory_xact_lock(48193,37); END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_hold_completion BEFORE INSERT ON logging.entries FOR EACH ROW EXECUTE FUNCTION logging.test_hold_completion()`);
    const ready = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const blocker = sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(48193,37)`;
      ready.resolve();
      await release.promise;
    });
    await ready.promise;
    let completed = false;
    const run = syncFromIpa().then(() => {
      completed = true;
    });
    try {
      let waiting = false;
      for (let attempt = 0; attempt < 200; attempt++) {
        const [row] = await sql<{ waiting: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_locks
          WHERE locktype='advisory' AND classid=48193 AND objid=37 AND NOT granted
          AND database=(SELECT oid FROM pg_database WHERE datname=current_database())) AS waiting`;
        if (row?.waiting) {
          waiting = true;
          break;
        }
        await Bun.sleep(10);
      }
      expect(waiting).toBe(true);
      expect(completed).toBe(false);
    } finally {
      release.resolve();
      await blocker;
      await run;
      await sql.unsafe("DROP TRIGGER test_hold_completion ON logging.entries; DROP FUNCTION logging.test_hold_completion()");
    }
    expect(
      await sql`SELECT 1 FROM logging.entries WHERE source='auth:ipa:sync' AND message='Sync complete' AND metadata->>'groupSnapshotAt' IS NOT NULL`,
    ).not.toHaveLength(0);
  });
  test("an ordinary login sync does not wait on the global administrator lock and has a fixed SQL budget", async () => {
    directory = [{ uid: "sync-ordinary", mail: "ordinary@example.test", entry: "entry-ordinary" }];
    await syncFromIpa();
    // Full sync reads durable configuration directly; warm the separate sign-in settings cache explicitly.
    expect(await syncUser("sync-ordinary")).toMatchObject({ status: "synced" });
    const meter = await meterSql();
    const ready = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const blocker = sql.begin(async (tx) => {
      await lockAdmins(tx);
      ready.resolve();
      await release.promise;
    });
    await ready.promise;
    let result: unknown;
    const operation = meter.during(async () => {
      result = await syncUser("sync-ordinary");
    });
    let completed = false;
    try {
      completed = await Promise.race([
        operation.then(
          () => true,
          () => true,
        ),
        Bun.sleep(200).then(() => false),
      ]);
    } finally {
      release.resolve();
      await blocker;
    }
    const statements = await operation.finally(() => meter.close());
    expect(completed).toBe(true);
    expect(result).toMatchObject({ status: "synced" });
    expect(statements.filter((statement) => statement.includes("pg_advisory"))).toEqual([]);
    console.info("P4 ordinary single-sync SQL statements", statements.length);
    expect(statements).toHaveLength(13);
  });
  test("single-user sign-in cannot use the administrator compatibility row as directory scope", async () => {
    directory = [{ uid: "compat-scope", mail: "compat@example.test", entry: "entry-compat" }];
    await syncFromIpa();
    const user = await account("compat-scope");
    if (!user) throw new Error("Missing fixture account");
    await sql`UPDATE auth.users SET is_admin=true WHERE id=${user.id}::uuid`;
    await settings.set("freeipa.groups.base_sync", ["cloud:admin"]);
    expect(await syncUser("compat-scope")).toEqual({ status: "out_of_scope", userId: user.id });
    expect((await sql`SELECT is_admin FROM auth.users WHERE id=${user.id}::uuid`)[0]?.is_admin).toBe(true);
  });
  test("an expired single-sync response cannot remove an account renewed after that response began", async () => {
    directory = [{ uid: "sync-renewed", mail: "renewed@example.test", entry: "entry-renewed" }];
    await syncFromIpa();
    const user = await account("sync-renewed");
    await sql`UPDATE auth.users SET is_admin=true WHERE id=${user!.id}::uuid`;
    rpc.mockImplementation(async () => {
      await sql`UPDATE auth.users SET account_expires=NULL,account_expires_observed_at=clock_timestamp() WHERE id=${user!.id}::uuid`;
      return { id: 0, error: null, result: { result: { ...record(directory[0]!), krbprincipalexpiration: ["20000101000000Z"] } } };
    });
    await syncUser("sync-renewed");
    expect((await sql`SELECT source,is_admin,account_expires FROM auth.users WHERE id=${user!.id}::uuid`)[0]).toMatchObject({
      source: "freeipa",
      is_admin: true,
      account_expires: null,
    });
  });
  test("an expired directory response cannot overwrite a newer Core owner", async () => {
    directory = [{ uid: "sync-returned", mail: "returned@example.test", entry: "entry-returned", expires: "20000101000000Z" }];
    const id = await insertAccount("sync-returned", "ipa", "returned@example.test");
    await sql`UPDATE auth.users SET is_admin=true WHERE id=${id}::uuid`;
    const ready = Promise.withResolvers<number>(),
      release = Promise.withResolvers<void>();
    const returned = sql.begin(async (tx) => {
      await lockAdmins(tx);
      const [backend] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      ready.resolve(backend!.pid);
      await release.promise;
      await tx`UPDATE auth.users SET source='core' WHERE id=${id}::uuid`;
      await tx`UPDATE auth.users SET is_admin=true WHERE id=${id}::uuid`;
    });
    const pid = await ready.promise;
    const sync = syncUser("sync-returned");
    try {
      let waiting = false;
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline && !waiting) {
        const [row] = await sql`SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory'
          AND ${pid}=ANY(pg_blocking_pids(pid))`;
        waiting = !!row;
        if (!waiting) await Bun.sleep(10);
      }
      expect(waiting).toBe(true);
    } finally {
      release.resolve();
    }
    await returned;
    await sync;
    expect((await sql`SELECT source,profile,is_admin FROM auth.users WHERE id=${id}::uuid`)[0]).toMatchObject({
      source: "core",
      profile: "user",
      is_admin: true,
    });
    expect(await sql`SELECT 1 FROM audit.events WHERE action='accounts.admin.none_left' AND target_id=${id}`).toHaveLength(0);
  });
  test.each(["lock", "expire"] as const)("a real single sync applies forced %s once when no administrator survives", async (effect) => {
    directory = [{ uid: "sync-loss", mail: "loss@example.test", entry: "entry-loss" }];
    await syncFromIpa();
    const user = await account("sync-loss");
    await sql`UPDATE auth.users SET is_admin=true WHERE id=${user!.id}::uuid`;
    await sql`TRUNCATE audit.events`;
    if (effect === "lock") directory[0]!.locked = true;
    else directory[0]!.expires = "20000101000000Z";
    expect(await syncUser("sync-loss")).toMatchObject({ status: effect === "lock" ? "locked" : "expired" });
    expect(await sql`SELECT 1 FROM audit.events WHERE action='accounts.admin.none_left' AND target_id=${user!.id}`).toHaveLength(1);
    if (effect === "lock") {
      await syncUser("sync-loss");
      expect(await sql`SELECT 1 FROM audit.events WHERE action='accounts.admin.none_left' AND target_id=${user!.id}`).toHaveLength(1);
    }
  });
  test("a withdrawal and a real directory lock serialize and record the forced loss", async () => {
    directory = [{ uid: "sync-race", mail: "sync-race@example.test", entry: "entry-race" }];
    await syncFromIpa();
    const directoryUser = await account("sync-race");
    const coreId = await insertAccount("core-race", "local", "core-race@example.test");
    await sql`UPDATE auth.users SET is_admin=true WHERE id=ANY(${sql.array([coreId, directoryUser!.id], "uuid")})`;
    directory[0]!.locked = true;
    const ready = Promise.withResolvers<number>(),
      release = Promise.withResolvers<void>();
    const withdrawal = withAdminTransaction({ action: "test.withdraw" }, async (tx) => {
      await tx`UPDATE auth.users SET is_admin=false WHERE id=${coreId}::uuid`;
      const [backend] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      ready.resolve(backend!.pid);
      await release.promise;
    });
    const pid = await ready.promise;
    const sync = syncUser("sync-race");
    try {
      let waiting = false;
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline && !waiting) {
        waiting =
          (
            await sql`SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory'
          AND ${pid}=ANY(pg_blocking_pids(pid))`
          ).length > 0;
        if (!waiting) await Bun.sleep(10);
      }
      expect(waiting).toBe(true);
    } finally {
      release.resolve();
    }
    await withdrawal;
    expect(await sync).toMatchObject({ status: "locked" });
    expect(await sql`SELECT 1 FROM audit.events WHERE action='accounts.admin.none_left' AND target_id=${directoryUser!.id}`).toHaveLength(
      1,
    );
  });
  test("a full sync records expiry that elapsed before its snapshot only on the transition", async () => {
    directory = [{ uid: "sync-time-expiry", mail: "time-expiry@example.test", entry: "entry-time-expiry" }];
    await syncFromIpa();
    const user = await account("sync-time-expiry");
    await sql`UPDATE auth.users SET is_admin=true,account_expires='2000-01-01T00:00:00Z' WHERE id=${user!.id}::uuid`;
    directory[0]!.expires = "20000101000000Z";
    await sql`TRUNCATE audit.events`;
    await syncFromIpa();
    await syncFromIpa();
    expect(await sql`SELECT 1 FROM audit.events WHERE action='accounts.admin.none_left'`).toHaveLength(1);
  });

  test("once the FreeIPA application owns the source, Core's full sync writes nothing", async () => {
    directory = [{ uid: "ada", mail: "ada@example.test", entry: "entry-ada" }];
    await switchSourceOwner("freeipa", true);
    try {
      await syncFromIpa();
    } finally {
      await switchSourceOwner("freeipa", false);
    }
    expect(rpc).not.toHaveBeenCalled();
    expect(await sql`SELECT 1 FROM auth.users WHERE uid='ada'`).toHaveLength(0);
  });

  test("fills account and group source identities without changing compatibility values", async () => {
    directory = [{ uid: "ada", mail: "ada@example.test", entry: "entry-ada" }];
    await syncFromIpa();
    expect((await sql`SELECT source,provider,external_id,status FROM auth.users WHERE uid='ada'`)[0]).toEqual({
      source: "freeipa",
      provider: "ipa",
      external_id: "ipauniqueid:entry-ada",
      status: "active",
    });
    expect((await sql`SELECT source,provider,external_id,status FROM auth.groups WHERE name='cloud'`)[0]).toEqual({
      source: "freeipa",
      provider: "ipa",
      external_id: "ipauniqueid:group-cloud",
      status: "active",
    });
    await syncFromIpa();
    expect((await sql`SELECT external_id FROM auth.groups WHERE name='cloud'`)[0]?.external_id).toBe("ipauniqueid:group-cloud");
  });

  test("full sync reports excluded administrator groups, while login sync never changes the claim or observation", async () => {
    await sql`UPDATE auth.sources SET may_set_admin=true WHERE id='freeipa'`;
    directory = [{ uid: "ada", mail: "ada@example.test", entry: "entry-ada" }];
    teams = { admins: ["ada"] };
    await syncFromIpa();
    const [before] = await sql`SELECT admin_claim,is_admin,admin_observed_at::text AS observation FROM auth.users WHERE uid='ada'`;
    expect(before).toMatchObject({ admin_claim: true, is_admin: true });
    expect(await sql`SELECT 1 FROM auth.groups WHERE name='admins'`).toHaveLength(0);
    rpc.mockResolvedValueOnce(list(directory.map(record))).mockResolvedValueOnce(
      list([
        { cn: ["cloud"], member_user: ["ada"] },
        { cn: ["people"], member_user: ["ada"] },
        { cn: ["admins"], member_group: ["nested-admins"] },
        { cn: ["nested-admins"], member_user: ["ada"] },
      ]),
    );
    await syncFromIpa();
    expect((await sql`SELECT admin_claim,is_admin FROM auth.users WHERE uid='ada'`)[0]).toMatchObject({
      admin_claim: true,
      is_admin: true,
    });
    const [beforeLogin] = await sql`SELECT admin_claim,is_admin,admin_observed_at::text AS observation FROM auth.users WHERE uid='ada'`;
    expect(await syncUser("ada")).toMatchObject({ status: "synced" });
    expect((await sql`SELECT admin_claim,is_admin,admin_observed_at::text AS observation FROM auth.users WHERE uid='ada'`)[0]).toEqual(
      beforeLogin,
    );
    // Keep an independent Core administrator so this directory withdrawal may take effect.
    await sql`INSERT INTO auth.users(uid,source,profile,is_admin,mail) VALUES ('core-admin','core','user',true,'core@example.test')`;
    teams = { admins: [], "nested-admins": [] };
    await syncFromIpa();
    expect((await sql`SELECT admin_claim,is_admin FROM auth.users WHERE uid='ada'`)[0]).toMatchObject({
      admin_claim: false,
      is_admin: false,
    });
  });

  test("unreadable administrator mapping and reserved directory names fail before any local change", async () => {
    directory = [{ uid: "ada", mail: "ada@example.test", entry: "entry-ada" }];
    await sql`INSERT INTO settings.entries(key,value) VALUES ('freeipa.admin_groups','unreadable')
      ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`;
    await expect(syncFromIpa()).rejects.toMatchObject({ key: "freeipa.admin_groups" });
    expect(await sql`SELECT 1 FROM auth.users`).toHaveLength(0);
    await settings.set("freeipa.admin_groups", ["admins"], undefined, { replaceUnreadable: true });
    teams = { "cloud:admin": ["ada"] };
    await expect(syncFromIpa()).rejects.toThrow("reserved Cloud administrator group");
    expect(await sql`SELECT 1 FROM auth.users`).toHaveLength(0);
  });

  test("group external IDs follow the directory and survive an omitted ID", async () => {
    directory = [{ uid: "ada", mail: "ada@example.test", entry: "entry-ada" }];
    teams = { team: ["ada"] };
    teamEntries = { team: "first-entry" };
    await syncFromIpa();
    const [before] = await sql`SELECT id,external_id FROM auth.groups WHERE name='team'`;
    expect(before?.external_id).toBe("ipauniqueid:first-entry");
    teamEntries = { team: "replacement-entry" };
    await syncFromIpa();
    expect((await sql`SELECT id,external_id FROM auth.groups WHERE name='team'`)[0]).toEqual({
      id: before?.id,
      external_id: "ipauniqueid:replacement-entry",
    });
    teamEntries = {};
    await syncFromIpa();
    expect((await sql`SELECT external_id FROM auth.groups WHERE name='team'`)[0]?.external_id).toBe("ipauniqueid:replacement-entry");
    rpc.mockResolvedValueOnce({ id: 0, error: null, result: { result: { ipauniqueid: ["added-again"] } } });
    expect((await addIpaGroup({ ipaSession: "fictional-session", cn: "team" })).ok).toBe(true);
    expect((await sql`SELECT external_id FROM auth.groups WHERE name='team'`)[0]?.external_id).toBe("ipauniqueid:added-again");
    rpc.mockResolvedValueOnce({ id: 0, error: null, result: { result: {} } });
    expect((await addIpaGroup({ ipaSession: "fictional-session", cn: "team" })).ok).toBe(true);
    expect((await sql`SELECT external_id FROM auth.groups WHERE name='team'`)[0]?.external_id).toBe("ipauniqueid:added-again");
  });

  test("a directory group rename still reconciles when its external ID stays the same", async () => {
    await settings.set("freeipa.sync_guard.max_group_deletion_percent", 100);
    directory = [{ uid: "ada", mail: "ada@example.test", entry: "entry-ada" }];
    teams = { "old-team": ["ada"] };
    teamEntries = { "old-team": "stable-team" };
    await syncFromIpa();
    teams = { "new-team": ["ada"] };
    teamEntries = { "new-team": "stable-team" };
    await syncFromIpa();
    expect(
      await sql<
        { name: string; external_id: string }[]
      >`SELECT name,external_id FROM auth.groups WHERE external_id='ipauniqueid:stable-team'`,
    ).toEqual([{ name: "new-team", external_id: "ipauniqueid:stable-team" }]);
    expect(await sql`SELECT id FROM auth.groups WHERE name='old-team'`).toHaveLength(0);
    expect(await groupsOf((await account("ada"))!.id)).toEqual(["cloud", "new-team", "people"]);
  });

  test("a new directory user with the email of an existing account gets a separate account", async () => {
    const existing = await insertAccount("ada", "ipa", "shared@example.test");
    directory = [{ uid: "grace", mail: "shared@example.test", entry: "entry-grace" }];

    await syncFromIpa();
    expect((await account("ada"))?.id).toBe(existing);
    expect(await account("grace")).toBeUndefined();
    expect(await syncUser("grace")).toEqual({ status: "not_found_local" });

    // The previous account left sync scope; the next sync gives the new user an account of its own.
    await syncFromIpa();
    const created = await account("grace");
    expect(created?.provider).toBe("ipa");
    expect(created?.id).not.toBe(existing);
    expect(await syncUser("grace")).toEqual({ status: "synced", userId: created!.id });
  });

  test("a renamed directory user keeps its account through the directory entry ID", async () => {
    directory = [{ uid: "ada", mail: "ada@example.test", entry: "entry-ada" }];
    await syncFromIpa();
    const original = await account("ada");
    expect(original?.ipa_entry_id).toBe("ipauniqueid:entry-ada");

    directory = [{ uid: "ada.l", mail: "ada.l@example.test", entry: "entry-ada" }];
    await syncFromIpa();
    expect(await account("ada")).toBeUndefined();
    expect(await account("ada.l")).toMatchObject({ id: original!.id, provider: "ipa", mail: "ada.l@example.test" });
  });

  test("sign-in reads the projection committed by a full sync while it waits for the account lock", async () => {
    directory = [{ uid: "ada", mail: "ada@example.test", entry: "entry-ada" }];
    await syncFromIpa();
    const user = await account("ada");
    if (!user) throw new Error("Missing fixture account");
    // Keep sync scope, but remove the full-profile membership in the next snapshot.
    const originalRpc = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (request) =>
      request.method === "group_find"
        ? list([
            { cn: ["cloud"], member_user: ["ada"] },
            { cn: ["people"], member_user: [] },
          ])
        : originalRpc(request),
    );
    const writer = await sql.reserve();
    let fullSync: Promise<void> | undefined;
    let signIn: ReturnType<typeof syncUser> | undefined;
    const blockedBy = async (pid: number) => {
      const deadline = performance.now() + 5_000;
      for (;;) {
        const [row] = await sql<{ pid: number }[]>`SELECT pid FROM pg_stat_activity
          WHERE datname=current_database() AND ${pid}::int=ANY(pg_blocking_pids(pid)) LIMIT 1`;
        if (row) return row.pid;
        if (performance.now() >= deadline) throw new Error("Expected the fixture writer to block the next phase");
        await Bun.sleep(10);
      }
    };
    try {
      await writer`BEGIN`;
      await writer`LOCK TABLE auth.groups IN SHARE MODE`;
      const [holder] = await writer<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      fullSync = syncFromIpa();
      // Full sync has updated and locked the account, but cannot yet rebuild memberships.
      const syncPid = await blockedBy(holder!.pid);
      signIn = syncUser("ada");
      await blockedBy(syncPid);
      await writer`COMMIT`;
      await fullSync;
      expect(await signIn).toEqual({ status: "synced", userId: user.id });
      expect((await sql<{ profile: string }[]>`SELECT profile FROM auth.users WHERE id=${user.id}::uuid`)[0]?.profile).toBe("guest");
    } finally {
      await writer`ROLLBACK`;
      writer.release();
      await Promise.allSettled([fullSync, signIn]);
    }
  }, 20_000);

  test("Make local (keep profile) retains the profile after a group edit removes sync scope", async () => {
    directory = [{ uid: "ada", mail: "ada@example.test", entry: "entry-ada" }];
    await syncFromIpa();
    const user = await account("ada");
    const [group] = await sql<{ id: string }[]>`SELECT id FROM auth.groups WHERE name='cloud' AND provider='ipa'`;
    rpc.mockResolvedValueOnce({ id: 0, error: null, result: { result: {} } });
    expect((await groups.removeMember({ id: group!.id, user: user!.id, ipaSession: "fixture-session" })).ok).toBe(true);
    expect((await sql<{ profile: string }[]>`SELECT profile FROM auth.users WHERE uid='ada'`)[0]?.profile).toBe("user");
    directory = [];
    await syncFromIpa();
    expect(await sql<{ provider: string; profile: string }[]>`SELECT provider,profile FROM auth.users WHERE uid='ada'`).toEqual([
      expect.objectContaining({ provider: "local", profile: "user" }),
    ]);
  });

  test("an existing account without a stored entry ID is bound by username", async () => {
    const existing = await insertAccount("ada", "ipa", "ada@example.test");
    directory = [{ uid: "ada", mail: "ada@example.test", entry: "entry-ada" }];

    await syncFromIpa();
    expect(await account("ada")).toMatchObject({ id: existing, provider: "ipa", ipa_entry_id: "ipauniqueid:entry-ada" });
  });

  test("a username reused by another directory entry gets no access to the previous account", async () => {
    directory = [{ uid: "ada", mail: "ada@example.test", entry: "entry-ada" }];
    await syncFromIpa();
    const previous = await account("ada");

    directory = [{ uid: "ada", mail: "ada@example.test", entry: "entry-other" }];
    expect(await syncUser("ada")).toEqual({ status: "not_found_local" });
    await syncFromIpa();
    expect(await account("ada")).toMatchObject({ id: previous!.id, provider: "local" });
  });

  test("an email collision is reported and the rest of the sync continues", async () => {
    directory = [
      { uid: "ada", mail: "ada@example.test", entry: "entry-ada" },
      { uid: "grace", mail: "grace@example.test", entry: "entry-grace" },
    ];
    await syncFromIpa();
    const ada = await account("ada");
    const grace = await account("grace");

    directory = [
      { uid: "ada", mail: "ada@example.test", entry: "entry-ada" },
      { uid: "grace", mail: "ada@example.test", entry: "entry-grace" },
      { uid: "linus", mail: "linus@example.test", entry: "entry-linus" },
    ];
    await syncFromIpa();
    expect(await account("ada")).toMatchObject({ id: ada!.id, mail: "ada@example.test" });
    expect(await account("grace")).toMatchObject({ id: grace!.id, mail: "grace@example.test" });
    expect((await account("linus"))?.provider).toBe("ipa");
    expect(await syncUser("grace")).toEqual({ status: "synced", userId: grace!.id });
    expect((await account("grace"))?.mail).toBe("grace@example.test");
  });

  test("a directory record without an entry ID neither replaces nor removes a bound account", async () => {
    directory = [{ uid: "ada", mail: "ada@example.test", entry: "entry-ada" }];
    await syncFromIpa();
    const bound = await account("ada");

    directory = [{ uid: "ada", mail: "ada@example.test", entry: null }];
    await syncFromIpa();
    expect(await account("ada")).toMatchObject({ id: bound!.id, provider: "ipa", ipa_entry_id: "ipauniqueid:entry-ada" });
    expect((await syncUser("ada")).status).toBe("fetch_failed");

    directory = [{ uid: "ada", mail: "ada@example.test", entry: null, locked: true }];
    await syncFromIpa();
    const [lock] = await sql<{ locked_at: Date | null }[]>`SELECT locked_at FROM auth.user_ipa_data WHERE user_id = ${bound!.id}::uuid`;
    expect(lock?.locked_at).not.toBeNull();
  });

  test("group memberships follow the directory identity, not the stored username", async () => {
    directory = [{ uid: "ada", mail: "ada@example.test", entry: "entry-ada" }];
    await syncFromIpa();
    const ada = await account("ada");
    await insertAccount("ada.l", "local", "ada.l@example.test");

    // The rename is held back because a local account uses the new username; another entry now uses the old one.
    directory = [
      { uid: "ada.l", mail: "ada@example.test", entry: "entry-ada" },
      { uid: "ada", mail: "other@example.test", entry: "entry-other" },
    ];
    teams = { "team-of-other": ["ada"], "team-of-ada": ["ada.l"] };
    await syncFromIpa();
    expect(await account("ada")).toMatchObject({ id: ada!.id, provider: "ipa" });
    expect(await groupsOf(ada!.id)).toEqual(["cloud", "people", "team-of-ada"]);
  });

  test("a transition blocked by a local account with the same email does not stop the sync", async () => {
    directory = [{ uid: "ada", mail: "shared@example.test", entry: "entry-ada" }];
    await syncFromIpa();
    const ada = await account("ada");
    await insertAccount("ada-local", "local", "shared@example.test");

    directory = [
      { uid: "ada", mail: "other@example.test", entry: "entry-other" },
      { uid: "grace", mail: "grace@example.test", entry: "entry-grace" },
    ];
    await syncFromIpa();
    expect(await account("ada")).toMatchObject({ id: ada!.id, provider: "ipa" });
    expect((await account("grace"))?.provider).toBe("ipa");
    expect(await syncUser("ada")).toEqual({ status: "not_found_local" });
  });

  test("migrate mode proposes a local account link and does not link it", async () => {
    await settings.set("freeipa.user_match_mode", "migrate");
    const local = await insertAccount("ada-local", "local", "ada@example.test");
    directory = [{ uid: "ada", mail: "ada@example.test", entry: "entry-ada" }];

    await syncFromIpa();
    expect(await account("ada-local")).toMatchObject({ id: local, provider: "local" });
    expect(await account("ada")).toBeUndefined();
  });
});
