import { afterAll, beforeEach, expect, setSystemTime, test } from "bun:test";
import { Hono } from "hono";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { createAuthRoutes } from "../../api/auth";
import { sql } from "../../runtime/clients";
import { accountLifecycle } from "../account-lifecycle";
import { magicLink } from "../auth-flows";
import type { AuthNotificationSender } from "../auth-flows/notification-sender";
import * as ipaUsers from "../ipa/users";
import { legalDocuments } from "../legal-documents";
import * as localAuth from "../providers/local/auth";
import * as localUsers from "../providers/local/users";
import { session } from "../session";
import * as settings from "../settings";
import { applyIpaAccountTransitionPolicy } from "./switching";
import * as users from "./users";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("emergency_login");
  afterAll(() => database.drop());
}
await import("../../../../../scripts/fixtures/authorization-preload");

const deliveries: string[] = [];
const sender: AuthNotificationSender = {
  sendMagicLink: async ({ email }) => {
    deliveries.push(`link:${email}`);
    return { id: "fixture", status: "queued" };
  },
  sendIpaLoginHint: async ({ email }) => {
    deliveries.push(`ipa:${email}`);
    return { id: "fixture", status: "queued" };
  },
  sendPasswordReset: async () => ({ id: "fixture", status: "suppressed" }),
  sendNewBrowserSignIn: async () => {},
};
const routes = new Hono().route("/auth", createAuthRoutes(sender));
const expired = new Date("2000-01-01T00:00:00Z");
const future = new Date("2100-01-01T00:00:00Z");
const reserved = async (marked = false, profile = "user", expires: Date | null = null) => {
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile,is_admin,emergency_admin,mail,account_expires)
    VALUES ('admin','core',${profile},true,${marked},'recovery@example.test',${expires}) RETURNING id`;
  return row!.id;
};
const expiry = async (id: string) => (await sql`SELECT account_expires FROM auth.users WHERE id=${id}::uuid`)[0]?.account_expires;

suiteFor(
  "database",
  "valkey",
  "nats",
)("emergency account sign-in and lifecycle", () => {
  beforeEach(async () => {
    setSystemTime(new Date("2030-01-02T03:04:05Z"));
    await sql`TRUNCATE auth.users CASCADE`.simple();
    deliveries.length = 0;
    await settings.set("user.category.login.enabled", true);
    await settings.set("user.category.guest.enabled", true);
    await settings.set("user.allow_self_registration", false);
    await settings.set("app.url", "https://cloud.example.test");
    await settings.set("freeipa.enable", true);
    await settings.set("freeipa.url", "ipa.example.test");
    await settings.set("freeipa.service_user", "fixture");
    await settings.set("freeipa.service_password", "fixture-only");
    await settings.set("freeipa.groups.base_sync", ["cloud"]);
    await settings.set("freeipa.groups.base_ipa_realm", ["people"]);
  });
  afterAll(() => setSystemTime());

  test.each([false, true])("email and username requests stay neutral for reserved accounts (marker %s)", async (marked) => {
    await reserved(marked);
    for (const selfRegistration of [false, true]) {
      await settings.set("user.allow_self_registration", selfRegistration);
      for (const email of ["recovery@example.test", "AdMiN", "unknown@example.test"]) {
        const request = magicLink.request({ email, category: "login" }, sender);
        expect(request.ok).toBe(true);
        await request.settled;
      }
      // Requests without a category must not reach Guest self-registration either.
      await magicLink.request({ email: "recovery@example.test" }, sender).settled;
      expect(deliveries).toEqual([]);
    }
    await sql`INSERT INTO auth.users(uid,source,profile,mail) VALUES ('ordinary','core','user','ordinary@example.test')`;
    await magicLink.request({ email: "ordinary@example.test" }, sender).settled;
    expect(deliveries).toEqual(["link:ordinary@example.test"]);
  });

  test.each([false, true])("existing email and account tokens cannot sign in the reserved identity (marker %s)", async (marked) => {
    const id = await reserved(marked);
    for (const expires of [null, expired]) {
      await sql`UPDATE auth.users SET account_expires=${expires} WHERE id=${id}::uuid`;
      for (const selfRegistration of [false, true]) {
        await settings.set("user.allow_self_registration", selfRegistration);
        const unknown = await magicLink.verify({
          token: await localAuth.createMagicLinkToken({ email: "unknown@example.test", category: "login" }),
        });
        for (const category of [undefined, "login"] as const)
          expect(
            await magicLink.verify({ token: await localAuth.createMagicLinkToken({ email: "recovery@example.test", category }) }),
          ).toEqual(unknown);
      }
      expect(await magicLink.verify({ token: await localAuth.createAccountLoginToken({ userId: id }) })).toEqual(
        await magicLink.verify({ token: await localAuth.createAccountLoginToken({ userId: "00000000-0000-4000-8000-000000000001" }) }),
      );
    }
    expect(await sql`SELECT id FROM auth.users`).toHaveLength(1);
  });

  test("a FreeIPA identity named admin keeps its directory sign-in hint", async () => {
    await sql`INSERT INTO auth.users(uid,source,profile,mail) VALUES ('admin','freeipa','user','directory@example.test')`;
    await magicLink.request({ email: "admin" }, sender).settled;
    expect(deliveries).toEqual(["ipa:directory@example.test"]);
  });

  test.each([false, true])("backfills leave the reserved identity without expiry (marker %s)", async (marked) => {
    const id = await reserved(marked);
    await sql`INSERT INTO auth.users(uid,source,profile,mail) VALUES ('ordinary','core','user','ordinary@example.test')`;
    await settings.set("user.account.local_user_expires_days", 30);
    await settings.set("user.account.local_guest_expires_days", 30);
    await accountLifecycle.runLocalUserBackfill();
    expect(await expiry(id)).toBeNull();
    expect((await sql`SELECT account_expires FROM auth.users WHERE uid='ordinary'`)[0]?.account_expires).not.toBeNull();
    await sql`UPDATE auth.users SET profile='guest' WHERE id=${id}::uuid`;
    await accountLifecycle.runGuestBackfill();
    expect(await expiry(id)).toBeNull();
  });

  test("manual, profile and extension paths do not assign reserved-account expiry", async () => {
    const id = await reserved();
    await settings.set("user.account.local_user_expires_days", 30);
    await settings.set("user.account.local_guest_expires_days", 30);
    expect(await localUsers.setExpiry({ id, profile: "user", accountExpires: future })).toMatchObject({ ok: false, status: 400 });
    expect(await expiry(id)).toBeNull();
    await settings.set("freeipa.enable", true);
    expect(await ipaUsers.setExpiry({ id, ipaSession: "unused", expiryDate: future.toISOString() })).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(await expiry(id)).toBeNull();
    expect(await users.setProfile({ id, profile: "guest" })).toMatchObject({ ok: true });
    expect(await expiry(id)).toBeNull();
    // A legacy date and a stale caller must not let self-extension assign a new one.
    await sql`UPDATE auth.users SET account_expires=${expired} WHERE id=${id}::uuid`;
    const user = await users.get({ id });
    if (!user) throw new Error("Missing fixture account");
    expect(await accountLifecycle.extendCurrentUserAccount({ user })).toMatchObject({ ok: false });
    expect(await expiry(id)).toEqual(expired);
  });

  test("returning the reserved uid to Core does not copy a directory expiry", async () => {
    await settings.set("user.account.local_guest_expires_days", 30);
    await sql`INSERT INTO auth.users(uid,source,profile,account_expires) VALUES ('admin','freeipa','user',${future})`;
    const id = (await sql`SELECT id FROM auth.users WHERE uid='admin'`)[0]!.id;
    expect(await applyIpaAccountTransitionPolicy({ userId: id, currentProfile: "user", policy: "demote_to_local_guest" })).toEqual({
      targetProfile: "guest",
      accountExpires: null,
    });
    expect(await expiry(id)).toBeNull();
  });

  test.each([false, true])("token recovery clears legacy expiry and issues a usable session (marker %s)", async (marked) => {
    const id = await reserved(marked, "user", expired);
    // This existing account has already accepted the current documents; the
    // assertion below exercises expiry recovery, independently of first-use consent.
    const { version, documents } = await legalDocuments();
    await sql`INSERT INTO auth.legal_acceptances(user_id,session_id,document_version,documents)
      VALUES (${id}::uuid,${crypto.randomUUID()}::uuid,${version},${JSON.stringify(documents)}::text::jsonb)`;
    const previous = process.env.ADMIN_LOGIN_TOKEN;
    process.env.ADMIN_LOGIN_TOKEN = "fixture-emergency-token";
    try {
      const response = await routes.request("/auth/admin-login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "fixture-emergency-token" }),
      });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(await expiry(id)).toBeNull();
      expect((await session.authenticate(body.session_token))?.user).toMatchObject({ id, uid: "admin", accountExpires: null });
    } finally {
      if (previous === undefined) delete process.env.ADMIN_LOGIN_TOKEN;
      else process.env.ADMIN_LOGIN_TOKEN = previous;
    }
  });
});
