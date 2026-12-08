import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { SQL } from "bun";
import { databaseSuite, initializeTestPlatform, useFreshDatabase } from "../../../../../scripts/fixtures/test-infra";

import { migrateAccountAdminSchema } from "../../../../core/src/migrate/core/account-admins";
import { migrateAccountSourceOperations } from "../../../../core/src/migrate/core/account-source-operations";
import { migrateAccountSourceWrites } from "../../../../core/src/migrate/core/account-source-writes";
import { migrateAccountSources } from "../../../../core/src/migrate/core/account-sources";
import { migrate as migrateAudit } from "../../../../core/src/migrate/core/audit";
import { migrate as migrateEvents } from "../../../../core/src/migrate/core/events";
import { migrateGroupLabels } from "../../../../core/src/migrate/core/group-labels";
import { migratePosix } from "../../../../core/src/migrate/core/posix";
import { mirrorIpaPosix } from "../ipa/posix";
import { providers } from "../providers";
import { set } from "../settings";
import { accountsAppService } from "./app";
import * as localGroups from "./local-groups";
import { createPosixRuntime, createPosixService, PosixError, posix } from "./posix";

let disposable: Awaited<ReturnType<typeof useFreshDatabase>> | undefined;

const localUsers = providers.local.users;
const suite = databaseSuite();
const admin = { id: "11111111-1111-4111-8111-111111111111", roles: ["admin"] };
const config = { enabled: true, rangeStart: 200000, rangeEnd: 200100, homeTemplate: "/home/{username}", loginShell: "/bin/bash" };

suite("isolated Linux identity migration and provisioning", () => {
  let db: SQL;
  let service: ReturnType<typeof createPosixService>;
  const createUser = async (uid: string, provider = "local", profile = "user") => {
    const [row] = await db<
      { id: string }[]
    >`INSERT INTO auth.users(uid, provider, profile) VALUES (${uid}, ${provider}, ${profile}) RETURNING id`;
    return row!.id;
  };
  beforeAll(async () => {
    disposable = await useFreshDatabase("posix");
    db = new SQL(disposable!.url);
    await db`CREATE SCHEMA IF NOT EXISTS auth`.simple();
    await db`CREATE SCHEMA IF NOT EXISTS settings`.simple();
    await db`CREATE TABLE IF NOT EXISTS auth.users(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), uid TEXT UNIQUE NOT NULL, provider TEXT NOT NULL, profile TEXT NOT NULL, display_name TEXT NOT NULL DEFAULT '')`.simple();
    await db`ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS mail TEXT, ADD COLUMN IF NOT EXISTS given_name TEXT, ADD COLUMN IF NOT EXISTS sn TEXT, ADD COLUMN IF NOT EXISTS admin BOOLEAN DEFAULT false, ADD COLUMN IF NOT EXISTS emergency_admin BOOLEAN NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS account_expires TIMESTAMPTZ`.simple();
    await db`CREATE TABLE IF NOT EXISTS auth.user_ipa_data(user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE, uid_number INTEGER)`.simple();
    await db`CREATE TABLE IF NOT EXISTS auth.groups(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), cn TEXT UNIQUE NOT NULL, name TEXT NOT NULL, provider TEXT NOT NULL, gid_number INTEGER, UNIQUE(provider,name))`.simple();
    await migrateGroupLabels(db);
    await db`ALTER TABLE auth.groups ADD COLUMN IF NOT EXISTS description TEXT, ADD COLUMN IF NOT EXISTS synced_at TIMESTAMPTZ`.simple();
    await db`CREATE TABLE IF NOT EXISTS auth.user_groups_v2(user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE, group_id UUID REFERENCES auth.groups(id) ON DELETE CASCADE, PRIMARY KEY(user_id,group_id))`.simple();
    await db`ALTER TABLE auth.user_ipa_data ADD COLUMN ipa_entry_id TEXT, ADD COLUMN locked_at TIMESTAMPTZ`.simple();
    await migrateAccountSources(db);
    await migrateAccountAdminSchema(db);
    // Account source storage binds handles for every writer, so the isolated schema carries it like production.
    await db`CREATE TABLE auth.group_groups_v2(parent_group_id UUID REFERENCES auth.groups(id) ON DELETE CASCADE, child_group_id UUID REFERENCES auth.groups(id) ON DELETE CASCADE, PRIMARY KEY(parent_group_id,child_group_id));
      CREATE TABLE auth.group_manager_users_v2(group_id UUID REFERENCES auth.groups(id) ON DELETE CASCADE, user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE, PRIMARY KEY(group_id,user_id));
      CREATE TABLE auth.group_manager_groups_v2(group_id UUID REFERENCES auth.groups(id) ON DELETE CASCADE, manager_group_id UUID REFERENCES auth.groups(id) ON DELETE CASCADE, PRIMARY KEY(group_id,manager_group_id));
      CREATE TABLE IF NOT EXISTS auth.ipa_user_effective_groups(user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE, group_name TEXT NOT NULL, PRIMARY KEY(user_id,group_name))`.simple();
    await migrateAccountSourceWrites(db);
    // Email writers check the claims of running directory operations.
    await migrateAccountSourceOperations(db);
    // The isolated POSIX schema has no credentials, but the administrator guard queries their RP scope.
    await db`CREATE TABLE auth.webauthn_credentials(user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE, rp_id TEXT)`.simple();
    await db`CREATE TABLE IF NOT EXISTS settings.entries(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TIMESTAMPTZ DEFAULT now())`.simple();
    await migratePosix(db);
    await migrateAudit();
    await migrateEvents(db);
    service = createPosixService(db, async () => [{ start: 1000000, end: 1999999 }]);
  });
  beforeEach(async () => {
    await db`TRUNCATE auth.user_posix, auth.posix_allocations, auth.user_groups_v2, auth.user_ipa_data, auth.groups, auth.users, settings.entries, audit.events, events.outbox CASCADE`.simple();
    await set("linux.identity_config", JSON.stringify(config), db);
  });
  afterAll(async () => {
    await db?.close();
    await disposable?.drop();
  });

  test.each(["foreign ciphertext", "invalid configuration"])("%s Linux configuration requires explicit replacement", async (kind) => {
    if (kind === "invalid configuration") await set("linux.identity_config", "fictional-invalid-json", db);
    const [initial] = await db`SELECT value FROM settings.entries WHERE key='linux.identity_config'`;
    const ciphertext = kind === "foreign ciphertext" ? "fictional-unreadable-ciphertext" : initial!.value;
    await db`UPDATE settings.entries SET value=${ciphertext}, updated_at='2026-01-02T03:04:05Z' WHERE key='linux.identity_config'`;
    expect((await service.overview(admin)).config.unreadable).toBe(true);
    await expect(service.configure(admin, { ...config, enabled: false })).rejects.toMatchObject({ code: "setting_unreadable" });
    const [row] = await db`SELECT value, updated_at FROM settings.entries WHERE key='linux.identity_config'`;
    expect(row!.value).toBe(ciphertext);
    expect(row!.updated_at.toISOString()).toBe("2026-01-02T03:04:05.000Z");
    await service.configure(admin, { ...config, enabled: false }, { replaceUnreadable: true });
    expect((await service.overview(admin)).config.unreadable).toBe(false);
  });

  test("the imported POSIX singleton follows a replacement platform client", async () => {
    const previous = await posix.configuration(admin);
    await initializeTestPlatform();
    expect(await posix.configuration(admin)).toEqual(previous);
  });

  test("local creation and guest promotion assign attributes through the real provider", async () => {
    const actor = { userId: admin.id, roles: admin.roles };
    const created = await localUsers.create({ data: { email: "new@example.test" }, profile: "user", accountExpires: null, actor });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error(created.error);
    const identity = (await service.get(admin, created.data.id)).user.identity;
    expect(identity).toMatchObject({ uidNumber: 200000, primaryGidNumber: 200000, loginShell: "/bin/bash" });
    const [event] = await db`SELECT actor_user_id FROM audit.events WHERE action = 'accounts.linux.provision'`;
    expect(event!.actor_user_id).toBe(admin.id);
    const guest = await localUsers.create({ data: { email: "guest@example.test" }, profile: "guest", accountExpires: null });
    if (!guest.ok) throw new Error(guest.error);
    expect((await service.get(admin, guest.data.id)).user.identity).toBeNull();
    expect((await localUsers.setProfile({ id: guest.data.id, profile: "user", accountExpires: null, actor })).ok).toBe(true);
    expect((await service.get(admin, guest.data.id)).user.identity?.uidNumber).toBe(200001);
    await localUsers.setProfile({ id: created.data.id, profile: "guest", accountExpires: null, actor });
    await localUsers.setProfile({ id: created.data.id, profile: "user", accountExpires: null, actor });
    expect((await service.get(admin, created.data.id)).user.identity).toEqual(identity);
  });

  test("disabled setup and unchanged full profiles do not backfill existing accounts", async () => {
    await set("linux.identity_config", JSON.stringify({ ...config, enabled: false }), db);
    const created = await localUsers.create({ data: { email: "disabled@example.test" }, profile: "user", accountExpires: null });
    if (!created.ok) throw new Error(created.error);
    await set("linux.identity_config", JSON.stringify(config), db);
    await localUsers.setProfile({ id: created.data.id, profile: "user", accountExpires: null });
    expect((await service.get(admin, created.data.id)).user.identity).toBeNull();
  });

  test("exhaustion rolls back new accounts, promotion and private group allocations", async () => {
    await set("linux.identity_config", JSON.stringify({ ...config, rangeEnd: config.rangeStart }), db);
    await service.provision(admin, await createUser("occupied"));
    const created = await localUsers.create({ data: { email: "failed@example.test" }, profile: "user", accountExpires: null });
    expect(created).toMatchObject({ ok: false, status: 409, error: "Linux identity assignment failed: range_exhausted" });
    expect(await db`SELECT id FROM auth.users WHERE mail = 'failed@example.test'`).toHaveLength(0);
    const guest = await createUser("guest", "local", "guest");
    expect((await localUsers.setProfile({ id: guest, profile: "user", accountExpires: null })).ok).toBe(false);
    expect((await db`SELECT profile FROM auth.users WHERE id = ${guest}::uuid`)[0]!.profile).toBe("guest");
    expect(await db`SELECT * FROM auth.groups`).toHaveLength(1);
    expect(await db`SELECT * FROM auth.posix_allocations`).toHaveLength(2);
  });

  test("automatic allocation shares the backfill lock and commits current defaults", async () => {
    const existing = await createUser("existing");
    await set("linux.identity_config", JSON.stringify({ ...config, homeTemplate: "/users/{username}", loginShell: "/bin/sh" }), db);
    const [created] = await Promise.all([
      localUsers.create({ data: { email: "parallel@example.test" }, profile: "user", accountExpires: null }),
      service.provision(admin, existing),
    ]);
    if (!created.ok) throw new Error(created.error);
    const users = await db<
      { uid_number: number; home_directory: string; login_shell: string }[]
    >`SELECT uid_number, home_directory, login_shell FROM auth.user_posix`;
    expect(new Set(users.map((row) => row.uid_number)).size).toBe(2);
    expect(users.every((row) => row.home_directory.startsWith("/users/") && row.login_shell === "/bin/sh")).toBe(true);
  });

  test("failed range inventory rolls back the account write, but guests do not query it", async () => {
    const runtime = createPosixRuntime(db, async () => {
      throw new PosixError("ipa_inventory_unavailable");
    });
    const insert = (profile: string) =>
      runtime.writeLocalAccount(async (tx) => {
        const [row] = await tx<
          { id: string }[]
        >`INSERT INTO auth.users(uid, provider, profile) VALUES (${profile}, 'local', ${profile}) RETURNING id`;
        return { ok: true, data: { id: row!.id } };
      });
    expect(await insert("user")).toMatchObject({ ok: false, error: "Linux identity assignment failed: ipa_inventory_unavailable" });
    expect(await db`SELECT id FROM auth.users`).toHaveLength(0);
    expect((await insert("guest")).ok).toBe(true);
    expect("writeLocalAccount" in runtime.service).toBe(false);
  });

  test("invalid guest names and FreeIPA accounts are not silently converted", async () => {
    const guest = await createUser("invalid.guest", "local", "guest");
    expect((await localUsers.setProfile({ id: guest, profile: "user", accountExpires: null })).ok).toBe(false);
    expect((await db`SELECT profile FROM auth.users WHERE id = ${guest}::uuid`)[0]!.profile).toBe("guest");
    const ipa = await createUser("ipauser", "ipa");
    expect((await localUsers.setProfile({ id: ipa, profile: "user", accountExpires: null })).ok).toBe(false);
    expect((await db`SELECT provider FROM auth.users WHERE id = ${ipa}::uuid`)[0]!.provider).toBe("ipa");
    expect(await db`SELECT * FROM auth.user_posix`).toHaveLength(0);
  });

  test("audit failure rolls back the newly created account and all identity data", async () => {
    await db`ALTER TABLE audit.events ADD CONSTRAINT reject_posix_test CHECK (action <> 'accounts.linux.provision')`.simple();
    try {
      await expect(
        localUsers.create({ data: { email: "audit-failure@example.test" }, profile: "user", accountExpires: null }),
      ).rejects.toThrow();
      expect(await db`SELECT * FROM auth.users`).toHaveLength(0);
      expect(await db`SELECT * FROM auth.user_posix`).toHaveLength(0);
      expect(await db`SELECT * FROM auth.groups`).toHaveLength(0);
      expect(await db`SELECT * FROM auth.posix_allocations`).toHaveLength(0);
    } finally {
      await db`ALTER TABLE audit.events DROP CONSTRAINT reject_posix_test`.simple();
    }
  });

  test("filters usernames and eligibility before pagination without treating search as a pattern", async () => {
    for (let index = 0; index < 55; index++) await createUser(`invalid.username.${index}`);
    const alice = await createUser("alice");
    await createUser("guest", "local", "guest");
    const ready = await service.overview(admin, null, { scope: "ready" });
    expect(ready.items.map((item) => item.id)).toEqual([alice]);
    expect(ready.nextCursor).toBeNull();
    expect((await service.overview(admin, null, { search: "ALIC" })).items.map((item) => item.id)).toEqual([alice]);
    expect((await service.overview(admin, null, { search: "%" })).items).toEqual([]);
    expect((await service.overview(admin, null, { scope: "all" })).nextCursor).not.toBeNull();
  });

  test("migration is additive and idempotent; preview never provisions", async () => {
    const id = await createUser("alice");
    await migratePosix(db);
    await migratePosix(db);
    expect((await service.get(admin, id)).user.state).toBe("ready");
    expect(await db`SELECT * FROM auth.posix_allocations`).toHaveLength(0);
  });
  test("concurrent provisioning produces one stable identity and primary group", async () => {
    const id = await createUser("alice");
    const results = await Promise.all(Array.from({ length: 5 }, () => service.provision(admin, id)));
    expect(new Set(results.map((result) => result.identity?.uidNumber)).size).toBe(1);
    expect(results[0]!.identity).toMatchObject({
      uidNumber: 200000,
      primaryGidNumber: 200000,
      homeDirectory: "/home/alice",
      loginShell: "/bin/bash",
    });
    expect(await db`SELECT * FROM auth.groups`).toHaveLength(1);
    expect(await db`SELECT * FROM auth.user_groups_v2`).toHaveLength(1);
  });
  test("different users allocate distinct IDs; deletion cannot reuse them", async () => {
    const alice = await createUser("alice");
    const bob = await createUser("bob");
    const results = await Promise.all([service.provision(admin, alice), service.provision(admin, bob)]);
    expect(new Set(results.map((result) => result.identity?.uidNumber)).size).toBe(2);
    await db`DELETE FROM auth.users WHERE id = ${alice}::uuid`;
    const carol = await createUser("carol");
    expect((await service.provision(admin, carol)).identity?.uidNumber).toBe(200002);
  });
  test("a referenced primary group cannot be deleted", async () => {
    const alice = await createUser("alice");
    await service.provision(admin, alice);
    await expect(
      (async () => {
        await db`DELETE FROM auth.groups WHERE id = (SELECT primary_group_id FROM auth.user_posix WHERE user_id = ${alice}::uuid)`;
      })(),
    ).rejects.toThrow();
    expect((await service.get(admin, alice)).user.state).toBe("prepared");
  });
  test("rejects guests, invalid names and existing group names", async () => {
    const guest = await createUser("guest", "local", "guest");
    await expect(service.provision(admin, guest)).rejects.toThrow("guest");
    const invalid = await createUser("Invalid.Name");
    await expect(service.provision(admin, invalid)).rejects.toThrow("invalid_name");
    const alice = await createUser("alice");
    await db`INSERT INTO auth.groups(cn, name, provider) VALUES ('local:alice','alice','local')`;
    await expect(service.provision(admin, alice)).rejects.toThrow("group_conflict");
    expect(await db`SELECT * FROM auth.posix_allocations`).toHaveLength(0);
  });
  test("range conflict fails closed and leaves no partial identity", async () => {
    const id = await createUser("alice");
    const conflicting = createPosixService(db, async () => [{ start: 199000, end: 200010 }]);
    await expect(conflicting.provision(admin, id)).rejects.toThrow("ipa_range_conflict");
    const ipa = await createUser("ipauser", "ipa");
    await db`INSERT INTO auth.user_ipa_data(user_id, uid_number) VALUES (${ipa}::uuid, 200001)`;
    await expect(service.provision(admin, id)).rejects.toThrow("ipa_range_conflict");
    expect(await db`SELECT * FROM auth.posix_allocations`).toHaveLength(0);
  });
  test("disabled configuration is rechecked; existing identities remain visible", async () => {
    const alice = await createUser("alice");
    await service.provision(admin, alice);
    await set("linux.identity_config", JSON.stringify({ ...config, enabled: false }), db);
    const bob = await createUser("bob");
    await expect(service.provision(admin, bob)).rejects.toThrow("setup_disabled");
    expect((await service.get(admin, alice)).user.identity?.uidNumber).toBe(200000);
  });
  test("defaults are materialized; overrides cannot change numeric identity", async () => {
    const alice = await createUser("alice");
    await service.provision(admin, alice);
    await set("linux.identity_config", JSON.stringify({ ...config, homeTemplate: "/srv/{username}" }), db);
    expect((await service.get(admin, alice)).user.identity?.homeDirectory).toBe("/home/alice");
    const changed = await service.update(admin, alice, { homeDirectory: "/srv/alice", loginShell: "/bin/zsh" });
    expect(changed.identity).toMatchObject({ uidNumber: 200000, homeDirectory: "/srv/alice" });
    await expect(service.update(admin, alice, { homeDirectory: "/../root", loginShell: "/bin/bash" })).rejects.toThrow("invalid_paths");
  });
  test("IPA mirroring preserves exact values, missing fields and provenance", async () => {
    const id = await createUser("ipauser", "ipa");
    const identity = {
      userId: id,
      uidNumber: 1234567,
      primaryGidNumber: 1234568,
      homeDirectory: "/srv/ipa/ipauser",
      loginShell: "/bin/zsh",
    };
    await mirrorIpaPosix(db, identity);
    await mirrorIpaPosix(db, identity);
    expect((await service.get(admin, id)).user.identity).toEqual({ ...identity, managedBy: "ipa" });
    await mirrorIpaPosix(db, { ...identity, loginShell: null });
    expect((await service.get(admin, id)).user.state).toBe("ipa_pending");
    await expect(service.update(admin, id, { homeDirectory: "/home/ipauser", loginShell: "/bin/bash" })).rejects.toThrow(
      "identity_not_locally_managed",
    );
    await db`UPDATE auth.users SET provider = 'local' WHERE id = ${id}::uuid`;
    expect((await service.get(admin, id)).user.state).toBe("provider_changed");
    await expect(service.provision(admin, id)).rejects.toThrow("provider_changed");
  });
  test("legacy IPA identity remains readable before the next full sync", async () => {
    const id = await createUser("ipauser", "ipa");
    await db`INSERT INTO auth.user_ipa_data(user_id,uid_number) VALUES (${id}::uuid,1234567)`;
    expect((await service.get(admin, id)).user).toMatchObject({ state: "ipa_pending", identity: { uidNumber: 1234567, loginShell: null } });
  });
  test("range exhaustion rolls back the entire user and group allocation", async () => {
    await set("linux.identity_config", JSON.stringify({ ...config, rangeEnd: 200000 }), db);
    await service.provision(admin, await createUser("alice"));
    await expect(service.provision(admin, await createUser("bob"))).rejects.toThrow("range_exhausted");
    expect(await db`SELECT * FROM auth.posix_allocations`).toHaveLength(2);
    expect(await db`SELECT * FROM auth.groups`).toHaveLength(1);
  });
  test("service authorization protects reads and writes outside HTTP", async () => {
    const actor = { ...admin, roles: ["user"] };
    await expect(service.overview(actor)).rejects.toThrow("admin_required");
    await expect(service.configure(actor, config)).rejects.toThrow("admin_required");
    await expect(service.provision(actor, crypto.randomUUID())).rejects.toThrow("admin_required");
  });
  test("existing local groups receive one stable GID and an audit event", async () => {
    const [group] = await db<
      { id: string }[]
    >`INSERT INTO auth.groups(cn,name,provider) VALUES ('local:staff','staff','local') RETURNING id`;
    const first = await service.provisionGroup(admin, group!.id);
    expect(await service.provisionGroup(admin, group!.id)).toEqual(first);
    const events = await db`SELECT * FROM audit.events WHERE action = 'accounts.linux.provision_group'`;
    expect(events).toHaveLength(1);
    expect(events[0]!.actor_user_id).toBe(admin.id);
  });
  test("creates POSIX groups atomically and shares allocation with existing-group preparation", async () => {
    const plain = await localGroups.create({ name: "existing" }, db);
    if (!plain.ok) throw new Error(plain.error);
    const [created, prepared] = await Promise.all([
      service.createGroup(admin, { name: "research", description: "Research team" }),
      service.provisionGroup(admin, plain.data.id),
    ]);
    expect(created).toMatchObject({ provider: "local", name: "research", description: "Research team" });
    expect(new Set([created.gidnumber, prepared.gidNumber]).size).toBe(2);
    expect(await service.provisionGroup(admin, created.id)).toEqual({ gidNumber: created.gidnumber });
    expect(await db`SELECT * FROM auth.posix_allocations WHERE kind = 'gid'`).toHaveLength(2);
    expect(await db`SELECT * FROM audit.events WHERE action = 'accounts.linux.provision_group'`).toHaveLength(2);
  });

  test("logical groups remain available with disabled Linux setup; POSIX creation rolls back", async () => {
    await set("linux.identity_config", JSON.stringify({ ...config, enabled: false }), db);
    const plain = await localGroups.create({ name: "logical-group" }, db);
    expect(plain).toMatchObject({ ok: true, data: { gidnumber: null } });
    await expect(service.createGroup(admin, { name: "research" })).rejects.toThrow("setup_disabled");
    expect(await db`SELECT * FROM auth.groups WHERE name = 'research'`).toHaveLength(0);
    expect(await db`SELECT * FROM auth.posix_allocations`).toHaveLength(0);
  });

  test("invalid POSIX names and cross-provider name conflicts leave no new group or allocation", async () => {
    for (const name of ["3team", "a".repeat(33)]) {
      await expect(service.createGroup(admin, { name })).rejects.toThrow("invalid_name");
    }
    await db`INSERT INTO auth.groups(cn,name,provider) VALUES ('research','research','ipa')`;
    await expect(service.createGroup(admin, { name: "research" })).rejects.toThrow("group_conflict");
    expect(await db`SELECT * FROM auth.groups WHERE provider = 'local'`).toHaveLength(0);
    expect(await db`SELECT * FROM auth.posix_allocations`).toHaveLength(0);
  });

  test("plain local group creation preserves name validation and conflict codes through the Accounts service", async () => {
    const actor = { userId: admin.id, uid: "admin", roles: admin.roles };
    expect(await accountsAppService.group.create({ actor, provider: "local", name: "💼", posix: false })).toMatchObject({
      ok: false,
      error: { code: "invalid_name", status: 400, message: "Choose a group name containing an ASCII letter, digit or hyphen." },
    });
    expect(await accountsAppService.group.create({ actor, provider: "local", name: "Büro Leitung", posix: false })).toMatchObject({
      ok: true,
      data: { name: "bro-leitung", label: "Büro Leitung", gidnumber: null },
    });
    expect(await accountsAppService.group.create({ actor, provider: "local", name: "bro leitung", posix: false })).toMatchObject({
      ok: false,
      error: { code: "group_conflict", status: 409, message: "A local group with the same normalized name already exists." },
    });
    expect(await db`SELECT * FROM auth.groups`).toHaveLength(1);
    expect(await db`SELECT * FROM auth.posix_allocations`).toHaveLength(0);
  });

  test("invalid POSIX names return bad input for both creation and conversion without an allocation", async () => {
    const plain = await localGroups.create({ name: "3team" }, db);
    if (!plain.ok) throw new Error(plain.error);
    await expect(service.createGroup(admin, { name: "3other" })).rejects.toMatchObject({ code: "invalid_name", status: 400 });
    await expect(service.provisionGroup(admin, plain.data.id)).rejects.toMatchObject({ code: "invalid_name", status: 400 });
    const actor = { userId: admin.id, uid: "admin", roles: admin.roles };
    expect(await accountsAppService.group.makePosix({ actor, id: plain.data.id })).toMatchObject({
      ok: false,
      error: { code: "invalid_name", status: 400 },
    });
    expect((await db`SELECT gid_number FROM auth.groups WHERE id=${plain.data.id}::uuid`)[0]!.gid_number).toBeNull();
    expect(await db`SELECT * FROM auth.groups`).toHaveLength(1);
    expect(await db`SELECT * FROM auth.posix_allocations`).toHaveLength(0);
  });

  test("POSIX creation derives the identifier from the same display text as the group APIs", async () => {
    const made = await service.createGroup(admin, { name: " Bu\u0308ro\u00a0  Leitung " });
    expect(made).toMatchObject({ name: "bro-leitung", label: "Büro Leitung" });
    expect((await db`SELECT cn,name,label FROM auth.groups WHERE id=${made.id}::uuid`)[0]).toEqual({
      cn: "local:bro-leitung",
      name: "bro-leitung",
      label: "Büro Leitung",
    });
    const dotted = await service.createGroup(admin, { name: "bad.name" });
    expect(dotted).toMatchObject({ name: "badname", label: "bad.name" });
  });

  test("POSIX creation preserves name validation errors and only reports actual name conflicts", async () => {
    for (const name of ["💼", "Büro\u200bLeitung"]) {
      const failed = await localGroups.create({ name }, db);
      if (failed.ok) throw new Error("Expected invalid group name");
      await expect(service.createGroup(admin, { name })).rejects.toMatchObject({
        code: "invalid_name",
        status: 400,
        message: failed.error,
      });
    }
    expect(await db`SELECT * FROM auth.groups`).toHaveLength(0);
    expect(await db`SELECT * FROM auth.posix_allocations`).toHaveLength(0);
    await service.createGroup(admin, { name: "Büro Leitung" });
    await expect(service.createGroup(admin, { name: "bro leitung" })).rejects.toMatchObject({
      code: "group_conflict",
      status: 409,
      message: "group_conflict",
    });
    const actor = { userId: admin.id, uid: "admin", roles: admin.roles };
    expect(await accountsAppService.group.create({ actor, provider: "local", name: "💼", posix: true })).toMatchObject({
      ok: false,
      error: { code: "invalid_name", status: 400, message: "Choose a group name containing an ASCII letter, digit or hyphen." },
    });
    expect(await accountsAppService.group.create({ actor, provider: "local", name: "bro leitung", posix: true })).toMatchObject({
      ok: false,
      error: { code: "group_conflict", status: 409 },
    });
    expect(await db`SELECT * FROM auth.groups`).toHaveLength(1);
    expect(await db`SELECT * FROM auth.posix_allocations`).toHaveLength(1);
  });

  test("exhausted ranges and audit failures roll back POSIX group creation", async () => {
    await set("linux.identity_config", JSON.stringify({ ...config, rangeEnd: config.rangeStart }), db);
    await service.createGroup(admin, { name: "first" });
    await expect(service.createGroup(admin, { name: "second" })).rejects.toThrow("range_exhausted");
    expect(await db`SELECT * FROM auth.groups`).toHaveLength(1);
    expect(await db`SELECT * FROM auth.posix_allocations`).toHaveLength(1);
    await set("linux.identity_config", JSON.stringify(config), db);
    await db`ALTER TABLE audit.events ADD CONSTRAINT reject_group_test CHECK (action <> 'accounts.linux.provision_group') NOT VALID`.simple();
    try {
      await expect(service.createGroup(admin, { name: "audit-failure" })).rejects.toThrow();
      expect(await db`SELECT * FROM auth.groups WHERE name = 'audit-failure'`).toHaveLength(0);
      expect(await db`SELECT * FROM auth.posix_allocations`).toHaveLength(1);
    } finally {
      await db`ALTER TABLE audit.events DROP CONSTRAINT reject_group_test`.simple();
    }
  });

  test("POSIX group writes require administrators and retry without allocating twice", async () => {
    const regular = { ...admin, roles: ["user"] };
    await expect(service.createGroup(regular, { name: "staff" })).rejects.toThrow("admin_required");
    await expect(service.provisionGroup(regular, crypto.randomUUID())).rejects.toThrow("admin_required");
    const created = await service.createGroup(admin, { name: "staff" });
    await expect(service.createGroup(admin, { name: "staff" })).rejects.toThrow("group_conflict");
    const results = await Promise.all([service.provisionGroup(admin, created.id), service.provisionGroup(admin, created.id)]);
    expect(results).toEqual([{ gidNumber: created.gidnumber }, { gidNumber: created.gidnumber }]);
    expect(await db`SELECT * FROM auth.posix_allocations`).toHaveLength(1);
    expect(await db`SELECT * FROM audit.events WHERE action = 'accounts.linux.provision_group'`).toHaveLength(1);
  });

  test("unavailable IPA inventory blocks POSIX creation without persisting a group", async () => {
    const offline = createPosixService(db, async () => {
      throw new PosixError("ipa_inventory_unavailable");
    });
    await expect(offline.createGroup(admin, { name: "staff" })).rejects.toThrow("ipa_inventory_unavailable");
    expect(await db`SELECT * FROM auth.groups`).toHaveLength(0);
  });

  test("the Accounts service creates and prepares local groups through the POSIX owner", async () => {
    const actor = { userId: admin.id, uid: "admin", roles: admin.roles };
    expect(
      await accountsAppService.group.create({ actor: { ...actor, roles: ["user"] }, provider: "local", name: "denied", posix: true }),
    ).toMatchObject({ ok: false, error: { status: 403 } });
    const created = await accountsAppService.group.create({ actor, provider: "local", name: "team", posix: true });
    expect(created).toMatchObject({ ok: true, data: { provider: "local", gidnumber: 200000 } });
    if (!created.ok) throw new Error(created.error.message);
    expect(await accountsAppService.group.makePosix({ actor, id: created.data.id, provider: "ipa" })).toEqual({
      ok: true,
      data: { gidnumber: 200000 },
    });
    await set("linux.identity_config", JSON.stringify({ ...config, enabled: false }), db);
    expect(await accountsAppService.group.create({ actor, provider: "local", name: "disabled", posix: true })).toMatchObject({
      ok: false,
      error: { code: "setup_disabled", status: 409 },
    });
    expect(await accountsAppService.group.makePosix({ actor, id: created.data.id })).toMatchObject({
      ok: false,
      error: { code: "setup_disabled", status: 409 },
    });
    expect(await db`SELECT * FROM auth.groups WHERE name = 'disabled'`).toHaveLength(0);
    expect((await db`SELECT gid_number FROM auth.groups WHERE id = ${created.data.id}::uuid`)[0]!.gid_number).toBe(200000);
  });

  test("configuration validates directory ranges before committing", async () => {
    expect(await service.configure(admin, { ...config, homeTemplate: "/srv/{username}" })).toMatchObject({
      homeTemplate: "/srv/{username}",
    });
    const invalid = createPosixService(db, async () => [{ start: 200050, end: 200150 }]);
    await expect(invalid.configure(admin, config)).rejects.toThrow("ipa_range_conflict");
    expect((await service.overview(admin)).config.homeTemplate).toBe("/srv/{username}");
  });
  test("flags duplicate numeric identities without rewriting them", async () => {
    const alice = await createUser("alice", "ipa");
    const bob = await createUser("bob", "ipa");
    for (const userId of [alice, bob])
      await mirrorIpaPosix(db, {
        userId,
        uidNumber: 1234567,
        primaryGidNumber: 1234568,
        homeDirectory: "/home/test",
        loginShell: "/bin/bash",
      });
    expect((await service.get(admin, alice)).user.state).toBe("identity_conflict");
    expect((await service.get(admin, bob)).user.identity?.uidNumber).toBe(1234567);
  });
  test("retained guest identities are not eligible; unknown IPA ranges fail closed", async () => {
    const alice = await createUser("alice");
    await service.provision(admin, alice);
    await db`UPDATE auth.users SET profile = 'guest' WHERE id = ${alice}::uuid`;
    expect((await service.get(admin, alice)).user.state).toBe("guest");
    await expect(service.provision(admin, alice)).rejects.toThrow("guest");
    await createUser("ipauser", "ipa");
    const offline = createPosixService(db, async () => []);
    await expect(offline.configure(admin, config)).rejects.toThrow("ipa_inventory_unavailable");
  });
});
