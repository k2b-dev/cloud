import { afterAll, beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import routes from "../../api/admin-core-settings";
import { sql } from "../../runtime/clients";
import type { RequestAuthority } from "../../server/middleware/auth";
import { session } from "../session";
import { createTestBrowserSignIn } from "../session/session.test-fixture";
import { buildProjectedUser } from "../session/user";
import * as settings from "../settings";
import { changeSourceAdminOwner, listAdminSources, previewSourceAdminOwner } from "./admin-sources";
import { applySourceAdmins } from "./source-admins";

let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
afterAll(async () => {
  await database?.drop();
});
suiteFor("database", "valkey")("administrator source ownership", () => {
  let authority: RequestAuthority;
  let admin: string;
  const person = async (uid: string, source = "freeipa", effective = false, claim = true) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile,is_admin,admin_claim,mail)
      VALUES (${uid},${source},'user',${effective},${claim},${`${uid}@example.test`}) RETURNING id`;
    if (source === "freeipa" && claim)
      await sql`INSERT INTO auth.ipa_user_effective_groups(user_id,group_name) VALUES (${row!.id}::uuid,'admins')`;
    return row!.id;
  };
  beforeAll(async () => {
    database = await useMigratedDatabase("admin_sources");
  });
  beforeEach(async () => {
    setSystemTime(new Date("2030-01-02T03:04:05Z"));
    await settings.set("app.url", "http://localhost:3000");
    await settings.set("freeipa.admin_groups", ["admins"]);
    await sql`TRUNCATE auth.users,audit.events CASCADE`.simple();
    await sql`UPDATE settings.migrations SET applied_at=now()-interval '7 minutes' WHERE name='account-admin-fields-v1'`;
    await sql`UPDATE auth.sources SET may_set_admin=false WHERE id='freeipa'`;
    admin = await person("core-admin", "core", true);
    const signIn = await createTestBrowserSignIn(admin);
    const user = buildProjectedUser({ id: admin, uid: "core-admin", provider: "local", profile: "user", effective_admin: true });
    authority = {
      actor: { kind: "user", user },
      accessSubject: { type: "user", userId: admin },
      credentialKind: "session",
      scopes: [],
      credentialProof: { kind: "session", userId: admin, sid: signIn.sid, authEpoch: 0, expiresAt: "2030-01-02T04:04:05Z" },
    };
  });
  afterAll(() => {
    setSystemTime();
  });
  test("turning on confirms the exact list; turning off preserves every field while the source is unavailable", async () => {
    const id = await person("directory");
    const preview = await previewSourceAdminOwner(authority, "freeipa");
    expect(preview).toEqual({ granted: [id], revoked: [] });
    expect(await changeSourceAdminOwner(authority, "freeipa", true, preview)).toMatchObject({ ok: true });
    expect((await sql`SELECT is_admin FROM auth.users WHERE id=${id}::uuid`)[0]?.is_admin).toBe(true);
    expect(await changeSourceAdminOwner(authority, "freeipa", false)).toMatchObject({ ok: true });
    expect((await sql`SELECT is_admin FROM auth.users WHERE id=${id}::uuid`)[0]?.is_admin).toBe(true);
    expect((await sql`SELECT updated_by FROM auth.sources WHERE id='freeipa'`)[0]?.updated_by).toBe(admin);
  });
  test("a changed preview requires a new confirmation", async () => {
    const preview = await previewSourceAdminOwner(authority, "freeipa");
    await person("new-claim");
    expect(await changeSourceAdminOwner(authority, "freeipa", true, preview)).toMatchObject({ ok: false, code: "ADMIN_PREVIEW_CHANGED" });
    expect((await sql`SELECT may_set_admin FROM auth.sources WHERE id='freeipa'`)[0]?.may_set_admin).toBe(false);
  });
  test("reenabling previews the current mapping even while stored claims describe the old mapping", async () => {
    const id = await person("new-mapping", "freeipa", false, false);
    await sql`INSERT INTO auth.ipa_user_effective_groups(user_id,group_name) VALUES (${id}::uuid,'new-admins')`;
    await settings.set("freeipa.admin_groups", ["new-admins"]);
    const preview = await previewSourceAdminOwner(authority, "freeipa");
    expect(preview).toEqual({ granted: [id], revoked: [] });
    expect(await changeSourceAdminOwner(authority, "freeipa", true, { granted: [], revoked: [] })).toMatchObject({
      ok: false,
      code: "ADMIN_PREVIEW_CHANGED",
    });
    expect(await changeSourceAdminOwner(authority, "freeipa", true, preview)).toMatchObject({ ok: true });
    expect((await sql`SELECT is_admin,admin_claim FROM auth.users WHERE id=${id}::uuid`)[0]).toMatchObject({
      is_admin: true,
      admin_claim: true,
    });
  });
  test("a projection rebuilt after confirmation cannot add an unconfirmed administrator", async () => {
    const id = await person("projection-race", "freeipa", false, false);
    const preview = await previewSourceAdminOwner(authority, "freeipa");
    expect(preview).toEqual({ granted: [], revoked: [] });
    await sql.unsafe(`CREATE FUNCTION auth.admin_preview_projection_race() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      INSERT INTO auth.ipa_user_effective_groups(user_id,group_name) VALUES ('${id}'::uuid,'admins'); RETURN NEW; END $$;
      CREATE TRIGGER admin_preview_projection_race BEFORE UPDATE ON auth.sources
      FOR EACH ROW WHEN (NEW.id='freeipa' AND NEW.may_set_admin) EXECUTE FUNCTION auth.admin_preview_projection_race()`);
    try {
      expect(await changeSourceAdminOwner(authority, "freeipa", true, preview)).toMatchObject({ ok: true });
      expect((await sql`SELECT is_admin,admin_claim FROM auth.users WHERE id=${id}::uuid`)[0]).toMatchObject({
        is_admin: false,
        admin_claim: false,
      });
    } finally {
      await sql`DROP TRIGGER admin_preview_projection_race ON auth.sources`;
      await sql`DROP FUNCTION auth.admin_preview_projection_race()`;
    }
  });
  test("reenabling after a long Core-owned interval applies the current mapping without reviving older reports", async () => {
    const id = await person("long-off", "freeipa", false, false);
    await sql`INSERT INTO auth.ipa_user_effective_groups(user_id,group_name) VALUES (${id}::uuid,'admins')`;
    await sql.begin((tx) => applySourceAdmins(tx, "freeipa", [{ id, admin: true, observedAt: "2029-01-01T00:00:00Z" }]));
    setSystemTime(new Date("2031-01-02T03:04:05Z"));
    const signIn = await createTestBrowserSignIn(admin);
    authority = {
      ...authority,
      credentialProof: { kind: "session", userId: admin, sid: signIn.sid, authEpoch: 0, expiresAt: "2031-01-02T04:04:05Z" },
    };
    const preview = await previewSourceAdminOwner(authority, "freeipa");
    expect(preview).toEqual({ granted: [id], revoked: [] });
    expect(await changeSourceAdminOwner(authority, "freeipa", true, preview)).toMatchObject({ ok: true });
    await sql.begin((tx) => applySourceAdmins(tx, "freeipa", [{ id, admin: false, observedAt: "2031-01-02T03:04:05Z" }]));
    await sql.begin((tx) => applySourceAdmins(tx, "freeipa", [{ id, admin: true, observedAt: "2030-01-02T03:04:05Z" }]));
    expect((await sql`SELECT is_admin,admin_claim FROM auth.users WHERE id=${id}::uuid`)[0]).toMatchObject({
      is_admin: false,
      admin_claim: false,
    });
  });
  test("taking source ownership fails as a whole if the claims remove the last permanent administrator", async () => {
    const id = await person("last", "freeipa", true, false);
    await sql`INSERT INTO auth.webauthn_credentials(user_id,name,credential_id,public_key,rp_id) VALUES (${id}::uuid,'Key','last',${new Uint8Array([1])},'localhost')`;
    // Keep the acting admin usable only temporarily: the permanent directory admin must survive.
    await sql`UPDATE auth.users SET account_expires='2030-02-01T00:00:00Z' WHERE id=${admin}::uuid`;
    const preview = await previewSourceAdminOwner(authority, "freeipa");
    expect(await changeSourceAdminOwner(authority, "freeipa", true, preview)).toMatchObject({ ok: false, code: "LAST_ADMIN" });
    expect((await sql`SELECT may_set_admin FROM auth.sources WHERE id='freeipa'`)[0]?.may_set_admin).toBe(false);
    expect((await sql`SELECT is_admin FROM auth.users WHERE id=${id}::uuid`)[0]?.is_admin).toBe(true);
    expect(await sql`SELECT 1 FROM audit.events WHERE error_code='LAST_ADMIN' AND outcome='denied'`).toHaveLength(1);
    expect(await sql`SELECT 1 FROM audit.events WHERE outcome='allowed'`).toHaveLength(0);
  });
  test("both switch directions wait six minutes; preview stays readable", async () => {
    await sql`UPDATE settings.migrations SET applied_at=now() WHERE name='account-admin-fields-v1'`;
    expect(await previewSourceAdminOwner(authority, "freeipa")).toEqual({ granted: [], revoked: [] });
    for (const enabled of [true, false])
      expect(await changeSourceAdminOwner(authority, "freeipa", enabled, { granted: [], revoked: [] })).toMatchObject({
        ok: false,
        code: "ADMIN_UPGRADE_PENDING",
      });
  });
  test("only a direct recent human web session may change ownership", async () => {
    const proof = authority.credentialProof;
    if (proof?.kind !== "session") throw new Error("fixture");
    const app: RequestAuthority = {
      ...authority,
      actor: {
        kind: "user",
        user: authority.actor.kind === "user" ? authority.actor.user : authority.actor.delegatedUser!,
        sessionKind: "app",
      },
    };
    for (const rejected of [
      app,
      { ...authority, credentialKind: "api_key" as const },
      { ...authority, credentialKind: "invocation" as const },
      {
        ...authority,
        actor: {
          kind: "user" as const,
          user: buildProjectedUser({ id: admin, provider: "local", profile: "user", effective_admin: false }),
        },
      },
    ])
      expect(await changeSourceAdminOwner(rejected, "freeipa", false)).toMatchObject({ ok: false, code: "FORBIDDEN" });
    await sql`UPDATE auth.session_families SET issued_at=now()-interval '11 minutes' WHERE sid=${proof.sid}::uuid`;
    expect(await changeSourceAdminOwner(authority, "freeipa", false)).toMatchObject({ ok: false, code: "REAUTHENTICATE" });
  });
  test("protected reports expose exactly the held account and its latest directory observation", async () => {
    const id = await person("held", "freeipa", true, true);
    await sql`INSERT INTO auth.webauthn_credentials(user_id,name,credential_id,public_key,rp_id) VALUES (${id}::uuid,'Key','held',${new Uint8Array([1])},'localhost')`;
    await sql`UPDATE auth.users SET account_expires='2030-02-01T00:00:00Z' WHERE id=${admin}::uuid`;
    await sql`UPDATE auth.sources SET may_set_admin=true WHERE id='freeipa'`;
    await sql.begin((tx) => applySourceAdmins(tx, "freeipa", [{ id, admin: false, observedAt: "2030-01-02T03:04:05.000001Z" }]));
    expect((await listAdminSources(authority)).protectedReports).toEqual([
      { id, source: "freeipa", uid: "held", displayName: "", observedAt: "2030-01-02T03:04:05.000001Z" },
    ]);
  });
  test("Core routes use the browser proof and preserve stable rejection codes", async () => {
    if (authority.actor.kind !== "user" || authority.credentialProof?.kind !== "session") throw new Error("fixture");
    const user = authority.actor.user;
    const data = {
      userId: admin,
      sid: authority.credentialProof.sid,
      authEpoch: 0,
      kind: "web" as const,
      expiresAt: "2030-01-02T04:04:05Z",
    };
    const authenticate = spyOn(session, "authenticateRequest").mockResolvedValue({ user, data });
    const headers = { Cookie: "session_token=fixture", "Content-Type": "application/json" };
    try {
      const id = await person("route-claim");
      const preview = await (await routes.request("/account-sources/freeipa/preview", { headers })).json();
      expect(preview).toEqual({ granted: [id], revoked: [] });
      const changed = await routes.request("/account-sources/freeipa", {
        method: "PUT",
        headers,
        body: JSON.stringify({ enabled: true, confirmed: { granted: [], revoked: [] } }),
      });
      expect(changed.status).toBe(409);
      expect(await changed.json()).toMatchObject({ code: "ADMIN_PREVIEW_CHANGED" });
      const german = await routes.request("/account-sources/freeipa", {
        method: "PUT",
        headers: { ...headers, "x-cloud-locale": "de-CH" },
        body: JSON.stringify({ enabled: true, confirmed: { granted: [], revoked: [] } }),
      });
      expect(await german.json()).toEqual({
        code: "ADMIN_PREVIEW_CHANGED",
        message: "Die Admin-Liste hat sich geändert. Vor dem Bestätigen die aktuelle Liste prüfen.",
      });
      expect(
        (
          await routes.request("/account-sources/freeipa", {
            method: "PUT",
            headers,
            body: JSON.stringify({ enabled: true, confirmed: preview }),
          })
        ).status,
      ).toBe(204);
      expect(await (await routes.request("/account-sources", { headers })).json()).toMatchObject({
        sources: [{ id: "freeipa", maySetAdmin: true }],
      });
      authenticate.mockResolvedValue({ user, data: { ...data, kind: "app" } });
      expect(
        (await routes.request("/account-sources/freeipa", { method: "PUT", headers, body: JSON.stringify({ enabled: false }) })).status,
      ).toBe(403);
      authenticate.mockResolvedValue({ user, data });
      await sql`UPDATE auth.session_families SET issued_at=now()-interval '11 minutes' WHERE sid=${data.sid}::uuid`;
      const old = await routes.request("/account-sources/freeipa", { method: "PUT", headers, body: JSON.stringify({ enabled: false }) });
      expect(old.status).toBe(403);
      expect(await old.json()).toMatchObject({ code: "REAUTHENTICATE" });
    } finally {
      authenticate.mockRestore();
    }
  });
});
