import { afterAll, beforeAll, beforeEach, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import * as settings from "../settings";
import { freeipa } from "../../server/services";
import { removeMember, del } from "../ipa/groups";
import { accountsAppService } from "./app";
import { session } from "../session";
import { buildProjectedUser } from "../session/user";
import { createTestBrowserSignIn } from "../session/session.test-fixture";
import routes from "../../api/admin-core-settings";
import { migratePasskeyRpIds } from "../../../../../packages/core/src/migrate/core/passkey-rp";
import { lockAdmins } from "./admin-guard";
import { listAdminSources, previewSourceAdminOwner, requireAdminMappingConfirmation } from "./admin-sources";
import type { RequestAuthority } from "../../server/middleware/auth";
import { providers } from "../providers";

let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
afterAll(async () => {
  await database?.drop();
});
suiteFor("database", "valkey")("administrator scope and mapping review", () => {
  let id: string, root: string, realm: string, child: string;
  let authority: RequestAuthority;
  let rpc: ReturnType<typeof spyOn<typeof freeipa.client, "call">>;
  let login: ReturnType<typeof spyOn<typeof session, "authenticateRequest">>;
  let serviceLogin: ReturnType<typeof spyOn<typeof providers.ipa.auth, "getServiceSession">>;
  const actor = () => ({ userId: id, uid: "directory-admin", roles: ["admin"] });
  const headers = { Cookie: "session_token=fixture", "Content-Type": "application/json" };
  const save = (updates: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    routes.request("/", { method: "PUT", headers, body: JSON.stringify({ updates, ...extra }) });
  const group = async (name: string) =>
    (
      await sql<{ id: string }[]>`INSERT INTO auth.groups(name,cn,source,synced_at)
    VALUES (${name},${name},'freeipa','2030-01-01T00:00:00Z') RETURNING id`
    )[0]!.id;
  beforeAll(async () => {
    database = await useMigratedDatabase("admin_scope_review");
  });
  beforeEach(async () => {
    setSystemTime(new Date("2030-01-02T03:04:05Z"));
    await sql`TRUNCATE auth.users,auth.groups,audit.events,logging.entries CASCADE`.simple();
    await sql`UPDATE auth.sources SET may_set_admin=false WHERE id='freeipa'`;
    await sql`UPDATE settings.migrations SET applied_at=now()-interval '7 minutes' WHERE name='account-admin-fields-v1'`;
    for (const [key, value] of Object.entries({
      "app.url": "https://old-rp.example.test",
      "freeipa.enable": true,
      "freeipa.url": "ipa.example.test",
      "freeipa.service_user": "fixture",
      "freeipa.service_password": "fictional",
      "freeipa.groups.base_sync": ["cloud"],
      "freeipa.groups.base_ipa_realm": ["people"],
      "freeipa.admin_groups": ["admins"],
      "user.app_approval.enabled": false,
    }))
      await settings.set(key, value);
    id = (
      await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile,is_admin,admin_claim,mail)
      VALUES ('directory-admin','freeipa','user',true,true,'admin@example.test') RETURNING id`
    )[0]!.id;
    root = await group("cloud");
    realm = await group("people");
    child = await group("child");
    await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES (${id}::uuid,${child}::uuid),(${id}::uuid,${realm}::uuid)`;
    await sql`INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id) VALUES (${root}::uuid,${child}::uuid)`;
    await sql`INSERT INTO auth.ipa_user_effective_groups(user_id,group_name) VALUES (${id}::uuid,'cloud'),(${id}::uuid,'people'),(${id}::uuid,'admins')`;
    await sql`INSERT INTO logging.entries(source,message,metadata)
      VALUES ('auth:ipa:sync','Sync complete','{"groupSnapshotAt":"2030-01-01T00:00:00Z"}'::jsonb)`;
    rpc = spyOn(freeipa.client, "call").mockResolvedValue({ id: 0, error: null, result: { result: {} } });
    serviceLogin = spyOn(providers.ipa.auth, "getServiceSession").mockResolvedValue("fixture");
    const signIn = await createTestBrowserSignIn(id);
    const user = buildProjectedUser({ id, uid: "directory-admin", provider: "ipa", profile: "user", effective_admin: true });
    const data = { userId: id, sid: signIn.sid, authEpoch: 0, kind: "web" as const, expiresAt: "2030-01-03T03:04:05Z" };
    login = spyOn(session, "authenticateRequest").mockResolvedValue({ user, data });
    authority = {
      actor: { kind: "user", user },
      accessSubject: { type: "user", userId: id },
      credentialKind: "session",
      scopes: [],
      credentialProof: { kind: "session", userId: id, sid: signIn.sid, authEpoch: 0, expiresAt: data.expiresAt },
    };
  });
  afterEach(() => {
    rpc.mockRestore();
    login.mockRestore();
    serviceLogin.mockRestore();
    setSystemTime();
  });

  test.each(["direct", "nested"] as const)("removing the admin from sync scope refuses before RPC (%s)", async (mode) => {
    const params = mode === "nested" ? { group: child } : { user: id };
    const target = mode === "nested" ? root : child;
    expect(await removeMember({ id: target, ipaSession: "fixture", ...params })).toMatchObject({ ok: false, code: "ADMIN_REMOVE_FIRST" });
    expect(rpc).not.toHaveBeenCalled();
  });
  test.each(["cloud", "people", "child"] as const)("deleting a group that supplies scope refuses before RPC (%s)", async (name) => {
    expect(await del({ id: name === "cloud" ? root : name === "people" ? realm : child, ipaSession: "fixture" })).toMatchObject({
      ok: false,
      code: "ADMIN_REMOVE_FIRST",
    });
    expect(rpc).not.toHaveBeenCalled();
  });
  test.each(["freeipa.groups.base_sync", "freeipa.groups.base_ipa_realm"])(
    "changing %s cannot spend the last administrator",
    async (key) => {
      const response = await save({ [key]: ["other"] });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "LAST_ADMIN" });
      expect(await settings.get<string[]>(key)).toEqual([key.endsWith("base_sync") ? "cloud" : "people"]);
    },
  );
  test("an attributed group refusal has exactly one durable denied audit", async () => {
    await sql`DELETE FROM auth.user_groups_v2 WHERE user_id=${id}::uuid AND group_id=${realm}::uuid`;
    await sql`INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id) VALUES (${realm}::uuid,${child}::uuid)`;
    expect(await accountsAppService.group.member.remove({ actor: actor(), id: realm, groupId: child })).toMatchObject({
      ok: false,
      error: { code: "ADMIN_REMOVE_FIRST" },
    });
    expect(
      await sql<
        { actor_user_id: string; outcome: string }[]
      >`SELECT actor_user_id,outcome FROM audit.events WHERE action='accounts.group.member.remove'`,
    ).toEqual([{ actor_user_id: id, outcome: "denied" }]);
    expect(rpc).not.toHaveBeenCalled();
  });
  test.each(["base_sync", "base_ipa_realm"])("the compatibility projection cannot supply real %s membership", async (scope) => {
    const response = await save({ [`freeipa.groups.${scope}`]: ["cloud:admin"] });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "LAST_ADMIN" });
  });
  test("an older group mirror refuses uncertainty instead of approving a destructive directory change", async () => {
    const unrelated = await group("unrelated");
    await sql`UPDATE auth.groups SET synced_at='2029-01-01T00:00:00Z'`;
    expect(await del({ id: unrelated, ipaSession: "fixture", actor: actor() })).toMatchObject({ ok: false, code: "ADMIN_SCOPE_UNCERTAIN" });
    expect(
      await sql<
        { actor_user_id: string; outcome: string }[]
      >`SELECT actor_user_id,outcome FROM audit.events WHERE error_code='ADMIN_SCOPE_UNCERTAIN'`,
    ).toEqual([{ actor_user_id: id, outcome: "denied" }]);
    expect(rpc).not.toHaveBeenCalled();
  });
  test("source-owned mapping changes require a recent direct browser and the exact proposed preview", async () => {
    await sql`UPDATE auth.sources SET may_set_admin=true WHERE id='freeipa'`;
    expect((await save({ "freeipa.admin_groups": ["different"] })).status).toBe(409);
    const preview = await (await routes.request("/account-sources/freeipa/preview?adminGroups=different", { headers })).json();
    expect(preview).toEqual({ granted: [], revoked: [id] });
    const proof = authority.credentialProof;
    if (proof?.kind !== "session" || authority.actor.kind !== "user") throw new Error("fixture");
    login.mockResolvedValue({
      user: authority.actor.user,
      data: { userId: id, sid: proof.sid, authEpoch: 0, kind: "app", expiresAt: proof.expiresAt },
    });
    expect((await save({ "freeipa.admin_groups": ["different"] }, { confirmedAdmins: preview })).status).toBe(403);
    login.mockResolvedValue({
      user: authority.actor.user,
      data: { userId: id, sid: proof.sid, authEpoch: 0, kind: "web", expiresAt: proof.expiresAt },
    });
    await sql`UPDATE auth.session_families SET issued_at=now()-interval '11 minutes' WHERE sid=${proof.sid}::uuid`;
    expect((await save({ "freeipa.admin_groups": ["different"] }, { confirmedAdmins: preview })).status).toBe(403);
  });
  test("an excluded hierarchy gap cannot authorize deleting an apparently unrelated scope group", async () => {
    // The full effective projection sees membership through an excluded intermediate group; the display mirror cannot.
    await sql`DELETE FROM auth.group_groups_v2 WHERE parent_group_id=${root}::uuid`;
    expect(await del({ id: root, ipaSession: "fixture" })).toMatchObject({ ok: false, code: "ADMIN_SCOPE_UNCERTAIN" });
    expect(rpc).not.toHaveBeenCalled();
  });
  test.each(["delete", "bulk"] as const)("resetting scope through %s cannot spend the last administrator", async (mode) => {
    const response =
      mode === "delete"
        ? await routes.request("/freeipa.groups.base_sync", { method: "DELETE", headers })
        : await save({}, { resets: ["freeipa.groups.base_sync"] });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "LAST_ADMIN" });
    expect(await settings.get<string[]>("freeipa.groups.base_sync")).toEqual(["cloud"]);
    expect(await sql`SELECT 1 FROM audit.events WHERE outcome='allowed'`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM audit.events WHERE outcome='denied' AND error_code='LAST_ADMIN'`).toHaveLength(1);
  });
  test("an empty administrator mapping is rejected even with Core ownership", async () => {
    expect((await save({ "freeipa.admin_groups": [] })).status).toBe(400);
  });
  test("the mapping gate also refuses API keys and the six-minute upgrade window", async () => {
    await sql`UPDATE auth.sources SET may_set_admin=true WHERE id='freeipa'`;
    await expect(
      sql.begin((tx) =>
        requireAdminMappingConfirmation(tx, { ...authority, credentialKind: "api_key" }, ["admins"], { granted: [], revoked: [] }),
      ),
    ).rejects.toMatchObject({ status: 403 });
    await sql`UPDATE settings.migrations SET applied_at=now() WHERE name='account-admin-fields-v1'`;
    const response = await save({ "freeipa.admin_groups": ["admins"] }, { confirmedAdmins: { granted: [], revoked: [] } });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "ADMIN_UPGRADE_PENDING" });
  });
  test("a confirmed mapping save and bulk reset use the source gate; unconfirmed DELETE cannot reset it", async () => {
    await sql`UPDATE auth.sources SET may_set_admin=true WHERE id='freeipa'`;
    const preview = { granted: [], revoked: [id] };
    expect((await save({ "freeipa.admin_groups": ["different"] }, { confirmedAdmins: preview })).status).toBe(204);
    expect((await routes.request("/freeipa.admin_groups", { method: "DELETE", headers })).status).toBe(409);
    expect((await save({}, { resets: ["freeipa.admin_groups"], confirmedAdmins: { granted: [], revoked: [] } })).status).toBe(204);
    expect(await settings.get<string[]>("freeipa.admin_groups")).toEqual(["admins"]);
  });
  test("scope changes are allowed with another permanent usable administrator", async () => {
    await sql`INSERT INTO auth.users(uid,source,profile,is_admin,mail) VALUES ('core','core','user',true,'core@example.test')`;
    expect((await save({ "freeipa.groups.base_sync": ["other"] })).status).toBe(204);
  });
  test("a fresh unrelated group can be deleted without rejecting all directory mutations", async () => {
    expect(await del({ id: await group("unrelated"), ipaSession: "fixture" })).toMatchObject({ ok: true });
    expect(rpc).toHaveBeenCalled();
  });
  test.each(["member", "group"] as const)("a redundant scope path does not authorize an administrator %s removal", async (mode) => {
    const alternate = await group("alternate-cloud");
    await settings.set("freeipa.groups.base_sync", ["cloud", "alternate-cloud"]);
    await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES (${id}::uuid,${alternate}::uuid)`;
    // Refuse the administrative removal itself: another RPC could concurrently remove the alternative.
    const result =
      mode === "member"
        ? await removeMember({ id: child, user: id, ipaSession: "fixture" })
        : await del({ id: root, ipaSession: "fixture" });
    expect(result).toMatchObject({ ok: false, code: "ADMIN_REMOVE_FIRST" });
    expect(rpc).not.toHaveBeenCalled();
  });
  test("read-only source calls share their lock and wait for an exclusive writer", async () => {
    const ready = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const shared = sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock_shared(hashtextextended('core.auth.admins',0))`;
      ready.resolve();
      await release.promise;
    });
    await ready.promise;
    const read = Promise.all([listAdminSources(authority), previewSourceAdminOwner(authority, "freeipa")]);
    let completed = false;
    try {
      completed = await Promise.race([read.then(() => true), Bun.sleep(1000).then(() => false)]);
    } finally {
      release.resolve();
      await shared;
    }
    await read;
    expect(completed).toBe(true);
    // A read must not pass a writer with uncommitted authority.
    const entered = Promise.withResolvers<void>(),
      done = Promise.withResolvers<void>();
    const writer = sql.begin(async (tx) => {
      await lockAdmins(tx);
      entered.resolve();
      await done.promise;
    });
    await entered.promise;
    let passed = false;
    const pending = listAdminSources(authority).then(() => {
      passed = true;
    });
    try {
      await Bun.sleep(50);
      expect(passed).toBe(false);
    } finally {
      done.resolve();
      await writer;
    }
    await pending;
  });
  test("a host change marks unknown keys before the next start, including later old-writer inserts", async () => {
    await sql`INSERT INTO auth.webauthn_credentials(user_id,name,credential_id,public_key)
      VALUES (${id}::uuid,'Unmarked','unknown-before',${new Uint8Array([1])})`;
    expect((await save({ "app.url": "https://new-rp.example.test" })).status).toBe(204);
    await sql`INSERT INTO auth.webauthn_credentials(user_id,name,credential_id,public_key)
      VALUES (${id}::uuid,'Old writer','unknown-after',${new Uint8Array([1])})`;
    await migratePasskeyRpIds();
    expect(await sql<{ rp_id: string }[]>`SELECT rp_id FROM auth.webauthn_credentials ORDER BY credential_id`).toEqual([
      { rp_id: "" },
      { rp_id: "" },
    ]);
  });
});
