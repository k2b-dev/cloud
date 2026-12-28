import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import type { Server } from "bun";
import { Hono } from "hono";
import { useTestAppRegistry } from "../../../../scripts/fixtures/app-registry";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { redis, sql } from "../runtime/clients";
import "../../../../scripts/fixtures/authorization-preload";
import adminSettings from "../api/admin-core-settings";
import { createAuthRoutes } from "../api/auth";
import { DEFAULT_ACCOUNT_CATEGORY_POLICY } from "../contracts/account-categories";
import { isAccountCategoryAllowed, readAccountCategoryPolicy } from "./account-category-policy";
import { accounts } from "./accounts";
import { ipa, magicLink, passwordReset } from "./auth-flows";
import type { AuthNotificationSender } from "./auth-flows/notification-sender";
import { createIdentityPublicRoutes } from "./identity";
import { resolveInvocationAuthority } from "./identity/invocation-actor";
import type { CloudInvocationClaims } from "./identity/invocation-token";
import { invalidateIdentityRuntimeConfig } from "./identity/runtime-config";
import { mandates } from "./mandates";
import { resolveOAuthTokenActor } from "./oauth-tokens";
import { providers } from "./providers";
import { serviceAccountCredentials } from "./service-account-credentials";
import { session } from "./session";
import { createTestBrowserSignIn, createTestSession } from "./session/session.test-fixture";
import * as settings from "./settings";
import { encryptValue } from "./settings/crypto";
import { preserveTestSettings } from "./settings/settings.test-fixture";

const suite = suiteFor("database", "valkey");
const policyKeys = ["guest", "login", "freeipa"]
  .flatMap((category) => [`user.category.${category}.enabled`, `user.category.${category}.visible`])
  .concat("user.category.login.label");
const localFull = { provider: "local", profile: "user" } as const;
const deliveries: string[] = [];
const ipaHints: string[] = [];
const sender: AuthNotificationSender = {
  sendMagicLink: async ({ token }) => {
    deliveries.push(token);
    return { id: "test", status: "suppressed" };
  },
  sendIpaLoginHint: async ({ email }) => {
    ipaHints.push(email);
    return { id: "test", status: "suppressed" };
  },
  sendNewBrowserSignIn: async () => {},
  sendPasswordReset: async () => ({ id: "test", status: "suppressed" }),
};

suite("isolated account category policy", () => {
  preserveTestSettings(["app.url", "user.allow_self_registration", ...policyKeys]);
  useTestAppRegistry(["mail", "spaces"]);
  let server: Server<unknown>;
  const user = async (provider = "local", profile = "user") => {
    const uid = `category-${crypto.randomUUID()}`;
    const [row] = await sql<
      { id: string; uid: string; mail: string }[]
    >`INSERT INTO auth.users(uid, provider, profile, mail) VALUES (${uid}, ${provider}, ${profile}, ${`${uid}@example.test`}) RETURNING id, uid, mail`;
    return row!;
  };
  beforeAll(async () => {
    for (const name of ["auth", "settings", "audit", "logging"])
      await (await import(`../../../../apps/cloud/services/core/src/migrate/core/${name}.ts`)).migrate();
    await (await import("../../../../apps/cloud/services/oauth/src/migrate.ts")).migrate();
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: createIdentityPublicRoutes().fetch });
    await settings.set("app.url", `http://127.0.0.1:${server.port}`);
    invalidateIdentityRuntimeConfig();
  }, 30000);
  beforeEach(async () => {
    for (const key of policyKeys) await settings.remove(key);
    await settings.set("user.allow_self_registration", false);
    deliveries.length = 0;
    ipaHints.length = 0;
  });
  afterAll(async () => {
    await server?.stop(true);
  });

  test("absent settings preserve access and custom labels have one policy snapshot", async () => {
    expect(await readAccountCategoryPolicy()).toEqual(DEFAULT_ACCOUNT_CATEGORY_POLICY);
    await settings.set("user.category.login.label", "  Firmenaccount  ");
    await settings.set("user.category.guest.visible", false);
    expect((await readAccountCategoryPolicy()).login.label).toBe("Firmenaccount");
    expect(await isAccountCategoryAllowed({ provider: "local", profile: "guest" })).toBe(true);
  });

  test("disabled FreeIPA rejects password operations before contacting the provider", async () => {
    await settings.set("user.category.freeipa.enabled", false);
    const login = spyOn(providers.ipa.auth, "login");
    const change = spyOn(providers.ipa.auth, "changeExpiredPassword");
    try {
      expect(await ipa.login({ username: "nobody", password: "unused" })).toMatchObject({ ok: false, status: 403 });
      expect(await ipa.changeExpiredPassword({ username: "nobody", currentPassword: "unused", newPassword: "unused" })).toMatchObject({
        ok: false,
        status: 403,
      });
      const reset = passwordReset.request({ email: "nobody@example.test" }, sender);
      expect(reset).toMatchObject({ ok: true });
      await reset.settled;
      expect(await passwordReset.complete({ token: "unused", newPassword: "unused" })).toMatchObject({ ok: false, status: 403 });
      expect(login).not.toHaveBeenCalled();
      expect(change).not.toHaveBeenCalled();
    } finally {
      login.mockRestore();
      change.mockRestore();
    }
  });

  test("durable denial beats a stale cache and malformed values fail closed", async () => {
    await settings.set("user.category.login.enabled", false);
    await redis.set("settings:user.category.login.enabled", "true");
    expect(await isAccountCategoryAllowed(localFull)).toBe(false);
    await sql`UPDATE settings.entries SET value = ${await encryptValue("false")} WHERE key = 'user.category.login.enabled'`;
    await expect(isAccountCategoryAllowed(localFull)).rejects.toThrow("Invalid account category");
    await expect(readAccountCategoryPolicy()).rejects.toThrow("Invalid account category");
  });

  test("admin API authorizes, saves atomically, audits, and enforces self-disable on the next request", async () => {
    const existing = await user();
    const token = await createTestSession(existing.id);
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    expect((await adminSettings.request("/account-categories")).status).toBe(401);
    expect((await adminSettings.request("/account-categories", { headers })).status).toBe(403);
    await sql`UPDATE auth.users SET is_admin = true WHERE id = ${existing.id}::uuid`;
    expect((await adminSettings.request("/account-categories", { headers })).status).toBe(200);
    const save = (updates: Record<string, unknown>) =>
      adminSettings.request("/", { method: "PUT", headers, body: JSON.stringify({ updates }) });
    expect((await save({ "user.category.login.label": "Must roll back", "user.category.guest.enabled": "invalid" })).status).toBe(400);
    expect((await readAccountCategoryPolicy()).login.label).toBe("Login");
    expect((await save({ "user.category.login.label": "Firmenaccount", "user.category.login.visible": false })).status).toBe(204);
    expect((await adminSettings.request("/account-categories", { headers })).status).toBe(200);
    expect((await readAccountCategoryPolicy()).login).toEqual({ enabled: true, visible: false, label: "Firmenaccount" });
    expect(
      await sql`SELECT id FROM audit.events WHERE action = 'accounts.categories.configure' AND actor_user_id = ${existing.id}::uuid`,
    ).toHaveLength(1);
    const refused = await save({ "user.category.login.enabled": false });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "LAST_ADMIN" });
    expect((await readAccountCategoryPolicy()).login.enabled).toBe(true);
    // Self-disable is permitted once an administrator in another category can still sign in.
    const keeper = await user("ipa");
    try {
      await sql`UPDATE auth.users SET is_admin=true WHERE id=${keeper.id}::uuid`;
      await sql`INSERT INTO auth.webauthn_credentials(user_id,name,credential_id,public_key,rp_id)
        VALUES (${keeper.id}::uuid,'Key',${keeper.uid},${new Uint8Array([1])},'127.0.0.1')`;
      expect((await save({ "user.category.login.enabled": false })).status).toBe(204);
      expect((await adminSettings.request("/account-categories", { headers })).status).toBe(401);
    } finally {
      await sql`DELETE FROM auth.users WHERE id=${keeper.id}::uuid`;
    }
  });

  test("hidden accounts keep sessions; disabling gates existing and new sessions without deletion", async () => {
    const existing = await user();
    const token = await createTestSession(existing.id);
    await settings.set("user.category.login.visible", false);
    expect((await session.authenticate(token))?.user.id).toBe(existing.id);
    await settings.set("user.category.login.enabled", false);
    expect(await session.authenticate(token)).toBeNull();
    await expect(createTestSession(existing.id)).rejects.toThrow("403");
    expect(await sql`SELECT id FROM auth.users WHERE id = ${existing.id}::uuid`).toHaveLength(1);
    await settings.set("user.category.login.enabled", true);
    expect((await session.authenticate(token))?.user.id).toBe(existing.id);
  });

  test("local creation and promotion reject disabled target categories", async () => {
    await settings.set("user.category.login.enabled", false);
    expect(
      await providers.local.users.create({ data: { email: "new@example.test" }, profile: "user", accountExpires: null }),
    ).toMatchObject({ ok: false, status: 403 });
    const guest = await user("local", "guest");
    expect(await providers.local.users.setProfile({ id: guest.id, profile: "user", accountExpires: null })).toMatchObject({
      ok: false,
      status: 403,
    });
    expect((await sql`SELECT profile FROM auth.users WHERE id = ${guest.id}::uuid`)[0]!.profile).toBe("guest");
  });

  test("category-bound magic links prevent crossover; legacy links remain valid", async () => {
    const existing = await user();
    await magicLink.request({ email: existing.mail, category: "guest" }, sender).settled;
    expect(deliveries).toHaveLength(0);
    await magicLink.request({ email: existing.mail, category: "login" }, sender).settled;
    expect(deliveries).toHaveLength(1);
    expect(await magicLink.verify({ token: deliveries[0]! })).toMatchObject({ ok: true, userId: existing.id });
    const legacy = await providers.local.auth.createMagicLinkToken({ email: existing.mail });
    expect(await magicLink.verify({ token: legacy })).toMatchObject({ ok: true, userId: existing.id });
    const pending = await providers.local.auth.createMagicLinkToken({ email: existing.mail, category: "login" });
    await settings.set("user.category.login.enabled", false);
    expect(await magicLink.verify({ token: pending })).toMatchObject({ ok: false, status: 403 });
  });

  test("usernames request links for local accounts, hint FreeIPA accounts, and never register", async () => {
    await settings.set("user.allow_self_registration", true);
    const full = await user();
    await magicLink.request({ email: ` ${full.uid.toUpperCase()} `, category: "login" }, sender).settled;
    expect(deliveries).toHaveLength(1);
    expect(await magicLink.verify({ token: deliveries[0]! })).toMatchObject({ ok: true, userId: full.id, email: full.mail });
    const guest = await user("local", "guest");
    await magicLink.request({ email: guest.uid, category: "guest" }, sender).settled;
    expect(deliveries).toHaveLength(2);
    expect(await magicLink.verify({ token: deliveries[1]! })).toMatchObject({ ok: true, userId: guest.id });
    await magicLink.request({ email: guest.uid, category: "login" }, sender).settled;
    expect(deliveries).toHaveLength(2);
    const directory = await user("ipa");
    await magicLink.request({ email: directory.uid }, sender).settled;
    expect(ipaHints).toEqual([directory.mail]);
    expect(deliveries).toHaveLength(2);
    const unknown = `category-missing-${crypto.randomUUID()}`;
    await magicLink.request({ email: unknown, category: "guest" }, sender).settled;
    expect(deliveries).toHaveLength(2);
    expect(ipaHints).toHaveLength(1);
    expect(await sql`SELECT id FROM auth.users WHERE lower(uid) = lower(${unknown})`).toHaveLength(0);
  });

  test("guest registration cannot create full accounts or disabled guests", async () => {
    await settings.set("user.allow_self_registration", true);
    await magicLink.request({ email: "never-full@example.test", category: "login" }, sender).settled;
    expect(deliveries).toHaveLength(0);
    const pending = await providers.local.auth.createMagicLinkToken({ email: "never-guest@example.test", category: "guest" });
    await settings.set("user.category.guest.enabled", false);
    expect(await magicLink.verify({ token: pending })).toMatchObject({ ok: false });
    expect(await sql`SELECT id FROM auth.users WHERE mail = 'never-guest@example.test'`).toHaveLength(0);
  });

  test("OAuth and cross-app invocations recheck the current category", async () => {
    const existing = await user("ipa", "guest");
    const [epoch] = await sql<{ auth_epoch: string | number }[]>`SELECT auth_epoch FROM auth.users WHERE id = ${existing.id}::uuid`;
    const oauth = { client_id: "cloud-cli", id: existing.id, sub: existing.id, scope: "read", auth_epoch: Number(epoch!.auth_epoch) };
    const claims: CloudInvocationClaims = {
      iss: "http://example.test",
      aud: "app:mail",
      token_use: "invocation",
      sub: existing.id,
      principal_type: "user",
      access_subject_type: "user",
      access_subject_id: existing.id,
      act: { sub: "app:core" },
      credential_kind: "session",
      scopes: [],
      op: "capability.query:messages",
      schema_hash: null,
      ver: 1,
      jti: crypto.randomUUID(),
      iat: 1,
      nbf: 1,
      exp: 30,
    };
    expect(await resolveOAuthTokenActor(oauth)).not.toBeNull();
    expect(await resolveInvocationAuthority(claims, sql)).not.toBeNull();
    await settings.set("user.category.freeipa.enabled", false);
    expect(await resolveOAuthTokenActor(oauth)).toBeNull();
    expect(await resolveInvocationAuthority(claims, sql)).toBeNull();
  });

  test("emergency recovery requires a valid token and explicit restoration", async () => {
    const [before] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM audit.events WHERE action = 'auth.admin-recovery'`;
    await settings.set("user.category.login.enabled", false);
    await settings.set("user.category.login.visible", false);
    const app = new Hono().route("/auth", createAuthRoutes(sender));
    const login = (token: string, restoreLocalLogin = false) =>
      app.request("/auth/admin-login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, restoreLocalLogin }),
      });
    const previousToken = process.env.ADMIN_LOGIN_TOKEN;
    delete process.env.ADMIN_LOGIN_TOKEN;
    try {
      expect((await login("invalid", true)).status).toBe(503);
      process.env.ADMIN_LOGIN_TOKEN = `recovery-${crypto.randomUUID()}`;
      expect((await login("invalid", true)).status).toBe(401);
      expect((await login(process.env.ADMIN_LOGIN_TOKEN)).status).toBe(403);
      expect(await isAccountCategoryAllowed(localFull)).toBe(false);
      expect((await login(process.env.ADMIN_LOGIN_TOKEN, true)).status).toBe(200);
      expect(await isAccountCategoryAllowed(localFull)).toBe(true);
      expect((await readAccountCategoryPolicy()).login.visible).toBe(false);
      expect(await sql`SELECT id FROM audit.events WHERE action = 'auth.admin-recovery'`).toHaveLength(before!.count + 1);
    } finally {
      if (previousToken === undefined) delete process.env.ADMIN_LOGIN_TOKEN;
      else process.env.ADMIN_LOGIN_TOKEN = previousToken;
    }
  });

  test("delegated API keys stop with their user, while independent resource credentials remain valid", async () => {
    const existing = await user();
    const owner = await accounts.users.get({ id: existing.id });
    if (!owner) throw new Error("Missing fixture user");
    const delegated = await serviceAccountCredentials.createUserApiToken({
      user: owner,
      browserSignIn: await createTestBrowserSignIn(owner.id),
      name: "Category test",
    });
    if (!delegated.ok) throw new Error(delegated.error.message);
    const [resource] = await sql<
      { id: string }[]
    >`INSERT INTO auth.service_accounts(name, kind, app_id, resource_type, resource_id) VALUES ('Category resource', 'resource_bound', 'mail', 'mailbox', ${crypto.randomUUID()}) RETURNING id`;
    const independent = await serviceAccountCredentials.createApiToken({
      serviceAccountId: resource!.id,
      name: "Independent",
      scopes: null,
    });
    if (!independent.ok) throw new Error(independent.error.message);
    expect(await serviceAccountCredentials.authenticateApiToken(delegated.data.token)).not.toBeNull();
    await settings.set("user.category.login.enabled", false);
    expect(await serviceAccountCredentials.authenticateApiToken(delegated.data.token)).toBeNull();
    expect(await serviceAccountCredentials.authenticateApiToken(independent.data.token)).not.toBeNull();
  });

  test("background mandates recheck category access without revoking the mandate", async () => {
    const existing = await user();
    const created = await mandates.create({
      authority: { kind: "interactive", userId: existing.id },
      subject: { type: "user", id: existing.id },
      ownerAppId: "mail",
      workloadType: "incoming.automation",
      workloadId: crypto.randomUUID(),
      policy: { version: 1, apps: ["spaces"], operations: ["capability.query:space.read"], actions: "deny" },
    });
    if (!created.ok) throw new Error(created.error.message);
    const request = { mandateId: created.data.id, ownerAppId: "mail", targetAppId: "spaces", operation: "capability.query:space.read" };
    expect((await mandates.validateIssueAuthority(request)).ok).toBe(true);
    await settings.set("user.category.login.enabled", false);
    expect((await mandates.validateIssueAuthority(request)).ok).toBe(false);
    await settings.set("user.category.login.enabled", true);
    expect((await mandates.validateIssueAuthority(request)).ok).toBe(true);
  });
});
