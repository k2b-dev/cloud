import { afterAll, afterEach, beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { databaseSuite } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import "../../../../scripts/fixtures/authorization-preload";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { env } from "../config/env";
import * as requestContext from "../server/request-context";
import { lockAdmins } from "../services/accounts/admin-guard";
import { AppApprovalError, appApproval } from "../services/app-approval";
import { authFlows } from "../services/auth-flows";
import {
  browserHash,
  type NewBrowserSignInNotice,
  type NewBrowserSignInNotifier,
  newBrowserCookie,
  type SignInMethod,
} from "../services/known-browsers";
import { session } from "../services/session";
import { loadCurrentUser } from "../services/session/user";
import * as settings from "../services/settings";
import { webauthn } from "../services/webauthn";
import { createAppApprovalRoutes } from "./app-approval";
import { createAuthRoutes } from "./auth";

// Same real authority and route fixtures as legal-consent.integration.test.ts.
// Only credential verification is stubbed; session.create and persistence remain real.
const suite = databaseSuite();
const issuer = "http://localhost:3000";
const NOW = new Date("2026-10-18T12:00:00Z");
const unused = async (): Promise<never> => {
  throw new Error("No messages in this fixture");
};
let notify: NewBrowserSignInNotifier = async () => {};
const handoff: NewBrowserSignInNotifier = (notice) => notify(notice);
const router = new Hono()
  .route(
    "/api/auth",
    createAuthRoutes({ sendMagicLink: unused, sendIpaLoginHint: unused, sendPasswordReset: unused, sendNewBrowserSignIn: handoff }),
  )
  .route("/api/auth/app-approval/v1", createAppApprovalRoutes({ notify: handoff }));
const cookieHeader = (cookie: string) => `${env.IS_DEVELOPMENT ? "cloud_browser" : "__Host-cloud_browser"}=${cookie}`;
const post = (path: string, body: unknown, cookie: string) =>
  router.request(`/api/auth/${path}`, {
    method: "POST",
    headers: {
      Origin: issuer,
      "Content-Type": "application/json",
      cookie: cookieHeader(cookie),
      "x-cloud-locale": "de-AT",
      "x-request-id": "known-browser-route-fixture",
    },
    body: JSON.stringify(body),
  });
const browserRows = (userId: string, cookie: string) => sql`
  SELECT * FROM auth.known_browsers WHERE user_id = ${userId}::uuid AND browser_hash = ${browserHash(userId, cookie)}
`;

const waitsForHandoff = async (start: () => Response | Promise<Response>, method: SignInMethod, device: string | null = null) => {
  const called = Promise.withResolvers<NewBrowserSignInNotice>();
  const release = Promise.withResolvers<void>();
  const received: NewBrowserSignInNotice[] = [];
  notify = async (notice) => {
    received.push(notice);
    called.resolve(notice);
    await release.promise;
  };
  let settled = false;
  const pending = Promise.resolve(start());
  void pending.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const notice = await Promise.race([
      called.promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("No new-browser handoff")), 3000);
      }),
    ]);
    expect(notice).toMatchObject({ method, device, locale: "de-AT", country: "AT", city: "Wien", signedInAt: NOW.toISOString() });
    // The session is committed and visible on another connection, but the response still waits.
    expect(await sql`SELECT sid FROM auth.session_families WHERE user_id = ${notice.userId}::uuid AND revoked_at IS NULL`).not.toHaveLength(
      0,
    );
    await Bun.sleep(20);
    expect(settled).toBe(false);
    expect(received).toHaveLength(1);
  } finally {
    clearTimeout(timer);
    release.resolve();
    await pending;
  }
  return pending;
};

suite("every successful web sign-in route remembers its browser", () => {
  const keys = [
    "app.url",
    "freeipa.enable",
    "user.app_approval.enabled",
    "user.category.login.enabled",
    "user.category.freeipa.enabled",
    "security.rate_limit_per_second",
  ];
  const previous = new Map<string, unknown>();
  let userId: string;
  let previousStart: Date;
  let restoreContext: () => void;
  beforeAll(async () => {
    for (const key of keys) previous.set(key, await settings.get(key));
    await settings.set("app.url", issuer);
    await settings.set("freeipa.enable", true);
    await settings.set("user.app_approval.enabled", true);
    await settings.set("user.category.login.enabled", true);
    await settings.set("user.category.freeipa.enabled", true);
    await settings.set("security.rate_limit_per_second", 1000);
  });
  beforeEach(async () => {
    setSystemTime(NOW);
    notify = async () => {};
    const [state] = await sql<{ started_at: Date }[]>`SELECT started_at FROM auth.device_trust_state`;
    previousStart = state!.started_at;
    await sql`UPDATE auth.device_trust_state SET started_at = ${new Date(NOW.getTime() - 15 * 86_400_000)}`;
    userId = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES (${userId}::uuid, ${`browser-route-${userId}`}, 'ipa', 'user')`;
    const describe = requestContext.describeRequest;
    const context = spyOn(requestContext, "describeRequest").mockImplementation((c) =>
      describe(c, {
        geoIp: {
          refresh: async () => {},
          install: () => {},
          lookup: () => ({ cityDatabase: true, asnDatabase: false, country: "AT", city: "Wien", network: null }),
          status: () => ({ city: null, asn: null }),
        },
      }),
    );
    restoreContext = () => context.mockRestore();
  });
  afterEach(async () => {
    restoreContext();
    await sql`UPDATE auth.device_trust_state SET started_at = ${previousStart}`;
    setSystemTime();
    await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  });
  afterAll(async () => {
    for (const [key, value] of previous) await settings.set(key, value);
  });

  test("ordinary browser sign-in never waits on the administrator lock and has a fixed SQL budget", async () => {
    // Warm process caches and the signer before measuring an established sign-in.
    const app = new Hono().post("/issue", async (c) => c.text(await session.create(c, userId, { method: "password", notify: null })));
    const issue = () => app.request("/issue", { method: "POST" });
    expect((await issue()).status).toBe(200);
    const meter = await meterSql();
    const ready = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const blocker = sql.begin(async (tx) => {
      await lockAdmins(tx);
      ready.resolve();
      await release.promise;
    });
    await ready.promise;
    let response: Response | undefined;
    const operation = meter.during(async () => {
      response = await issue();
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
    expect(response?.status).toBe(200);
    expect(statements.filter((statement) => statement.includes("pg_advisory"))).toEqual([]);
    console.info("P4 ordinary browser sign-in SQL statements", statements.length);
    expect(statements).toHaveLength(15);
  });

  for (const path of [
    "login",
    "passkeys/authentication/verify",
    "verify-token",
    "password-reset/complete",
    "change-expired-password",
    "app-approval/v1/login/complete",
  ] as const) {
    test(`${path}: writes after success and leaves no rows after failed verification`, async () => {
      const user = await loadCurrentUser({ userId });
      if (!user) throw new Error("Missing route fixture user");
      const [epoch] = await sql<{ auth_epoch: string | number }[]>`SELECT auth_epoch FROM auth.users WHERE id = ${userId}::uuid`;
      const success = { ok: true, userId, user } as const;
      const failure = { ok: false, status: 401, reason: "invalid_credentials", message: "Invalid credentials" } as const;
      const authEpoch = Number(epoch!.auth_epoch);
      const ipa = spyOn(authFlows.ipa, "login").mockResolvedValue({ ...success, authEpoch });
      const expired = spyOn(authFlows.ipa, "changeExpiredPassword").mockResolvedValue({
        ...success,
        authEpoch,
        signOutOthersFailed: false,
      });
      const email = spyOn(authFlows.magicLink, "verify").mockResolvedValue({ ...success, email: null, createdGuest: false });
      const reset = spyOn(authFlows.passwordReset, "complete").mockResolvedValue({ ...success, authEpoch, signOutOthersFailed: false });
      const passkey = spyOn(webauthn, "finishAuthentication").mockResolvedValue({
        ok: true,
        data: {
          user,
          passkey: {
            id: crypto.randomUUID(),
            userId,
            name: "Fixture",
            transports: [],
            deviceType: null,
            backedUp: false,
            createdAt: NOW.toISOString(),
            lastUsedAt: null,
          },
        },
      });
      // Cloud Login completion links the session to the approving device, so the device must exist.
      const deviceId = crypto.randomUUID();
      const deviceKeys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
      const jwk = await crypto.subtle.exportKey("jwk", deviceKeys.publicKey);
      await sql`INSERT INTO auth.app_devices(id,issuer,user_id,name,public_key,assisted,enrolled_by)
        VALUES (${deviceId}::uuid,${issuer},${userId}::uuid,'Fixture',${JSON.stringify({ kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y })}::text::jsonb,false,${userId}::uuid)`;
      const approval = spyOn(appApproval, "consumeLogin").mockResolvedValue({
        userId,
        authEpoch,
        deviceId,
        deviceName: "Jana’s phone",
      });
      const create = spyOn(session, "create");
      const cookie = newBrowserCookie();
      const body = {
        login: { username: user.uid, password: "fixture" },
        "passkeys/authentication/verify": { response: {} },
        "verify-token": { token: crypto.randomUUID() },
        "password-reset/complete": { token: crypto.randomUUID(), newPassword: "fixture-password", confirmPassword: "fixture-password" },
        "change-expired-password": {
          username: user.uid,
          currentPassword: "fixture-old",
          newPassword: "fixture-password",
          confirmPassword: "fixture-password",
        },
        "app-approval/v1/login/complete": { requestId: crypto.randomUUID(), browserSecret: "a".repeat(42) + "A" },
      }[path];
      try {
        const methods = {
          login: "password",
          "passkeys/authentication/verify": "passkey",
          "verify-token": "email_code",
          "password-reset/complete": "password_reset",
          "change-expired-password": "expired_password",
          "app-approval/v1/login/complete": "cloud_login",
        } as const;
        const response = await waitsForHandoff(
          () => post(path, body, cookie),
          methods[path],
          path === "app-approval/v1/login/complete" ? "Jana’s phone" : null,
        );
        if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
        expect(create).toHaveBeenCalledTimes(1);
        expect(await browserRows(userId, cookie)).toHaveLength(1);
        expect(response.headers.get("set-cookie")).toContain(cookieHeader(cookie));
        expect(await sql<{ country: string }[]>`SELECT country FROM auth.sign_in_countries WHERE user_id = ${userId}::uuid`).toEqual([
          { country: "AT" },
        ]);
        await sql`DELETE FROM auth.known_browsers WHERE user_id = ${userId}::uuid`;
        await sql`DELETE FROM auth.sign_in_countries WHERE user_id = ${userId}::uuid`;
        ipa.mockResolvedValue(failure);
        expired.mockResolvedValue(failure);
        email.mockResolvedValue({ ok: false, status: 401, message: "Invalid token" });
        reset.mockResolvedValue({ ok: false, status: 401, reason: "invalid_or_expired", message: "Invalid token" });
        passkey.mockResolvedValue({ ok: false, error: { code: "INVALID", status: 401, message: "Invalid proof" } });
        approval.mockRejectedValue(new AppApprovalError("CONFLICT", 409));
        const refused = await post(path, body, cookie);
        expect(refused.status).toBe(path === "app-approval/v1/login/complete" ? 409 : 401);
        expect(create).toHaveBeenCalledTimes(1);
        expect(refused.headers.get("set-cookie")).toBeNull();
        expect(await browserRows(userId, cookie)).toHaveLength(0);
        expect(await sql`SELECT country FROM auth.sign_in_countries WHERE user_id = ${userId}::uuid`).toHaveLength(0);
      } finally {
        for (const spy of [ipa, expired, email, reset, passkey, approval, create]) spy.mockRestore();
      }
    });
  }

  test("verify-token: a newly created guest remembers the browser without a sign-in notice", async () => {
    const user = await loadCurrentUser({ userId });
    if (!user) throw new Error("Missing route fixture user");
    const email = spyOn(authFlows.magicLink, "verify").mockResolvedValue({ ok: true, userId, user, email: null, createdGuest: true });
    const sender = { notify: async () => {} };
    const notification = spyOn(sender, "notify");
    notify = sender.notify;
    const cookie = newBrowserCookie();
    try {
      const response = await post("verify-token", { token: crypto.randomUUID() }, cookie);
      expect(response.ok).toBe(true);
      expect(notification).not.toHaveBeenCalled();
      const rows = await browserRows(userId, cookie);
      expect(rows).toHaveLength(1);
      expect(rows[0].notified_at).not.toBeNull();
      expect(rows[0].notice).toBeNull();
    } finally {
      email.mockRestore();
      notification.mockRestore();
    }
  });

  test.each(["new", "unmarked", "marked", "directory"] as const)(
    "admin-login: %s emergency row keeps the browser and marker semantics",
    async (kind) => {
      const originalToken = process.env.ADMIN_LOGIN_TOKEN;
      const [before] = await sql<{ id: string }[]>`SELECT id FROM auth.users WHERE uid='admin'`;
      // Keep any pre-existing account untouched while testing both INSERT and conflict-update paths.
      if (before) await sql`UPDATE auth.users SET uid=${`known-browser-saved-${before.id}`} WHERE id=${before.id}::uuid`;
      const token = "known-browser-admin-fixture";
      process.env.ADMIN_LOGIN_TOKEN = token;
      const cookie = newBrowserCookie();
      const create = spyOn(session, "create");
      const warning = spyOn(console, "warn");
      try {
        let existingId: string | undefined;
        if (kind !== "new") {
          const [existing] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,admin,emergency_admin)
          VALUES('admin',${kind === "directory" ? "ipa" : "local"},'user',${kind !== "directory"},${kind === "marked"}) RETURNING id`;
          if (!existing) throw new Error("Missing emergency fixture");
          existingId = existing.id;
        }
        const refused = await post("admin-login", { token: "wrong-token" }, cookie);
        expect(refused.status).toBe(401);
        expect(create).not.toHaveBeenCalled();
        expect(refused.headers.get("set-cookie")).toBeNull();
        expect(
          await sql`SELECT id FROM auth.known_browsers WHERE browser_hash = ${browserHash(existingId ?? userId, cookie)}`,
        ).toHaveLength(0);
        const response = await waitsForHandoff(() => post("admin-login", { token }, cookie), "admin_token");
        if (!response.ok) throw new Error(`admin-login: ${response.status} ${await response.text()}`);
        const [admin] = await sql<
          { id: string; emergency_admin: boolean }[]
        >`SELECT id, emergency_admin FROM auth.users WHERE uid = 'admin'`;
        expect(admin?.emergency_admin).toBe(kind === "new" || kind === "marked");
        if (kind === "directory")
          expect(warning.mock.calls.some((call) => String(call[1]).includes("Emergency recovery converted a FreeIPA account"))).toBe(true);
        if (!admin) throw new Error("Missing emergency account after sign-in");
        if (existingId) expect(admin.id).toBe(existingId);
        expect(create).toHaveBeenCalledTimes(1);
        expect(await browserRows(admin.id, cookie)).toHaveLength(1);
        expect(response.headers.get("set-cookie")).toContain(cookieHeader(cookie));
      } finally {
        warning.mockRestore();
        create.mockRestore();
        if (originalToken === undefined) delete process.env.ADMIN_LOGIN_TOKEN;
        else process.env.ADMIN_LOGIN_TOKEN = originalToken;
        await sql`DELETE FROM auth.users WHERE uid='admin'`;
        if (before) await sql`UPDATE auth.users SET uid='admin' WHERE id=${before.id}::uuid`;
      }
    },
  );

  test("admin-login keeps a locked FreeIPA admin locked without taking over its source", async () => {
    const originalToken = process.env.ADMIN_LOGIN_TOKEN;
    const [before] = await sql<{ id: string }[]>`SELECT id FROM auth.users WHERE uid='admin'`;
    if (before) await sql`UPDATE auth.users SET uid=${`known-browser-saved-${before.id}`} WHERE id=${before.id}::uuid`;
    process.env.ADMIN_LOGIN_TOKEN = "known-browser-locked-admin";
    try {
      await sql`UPDATE auth.users SET uid='admin' WHERE id=${userId}::uuid`;
      await sql`INSERT INTO auth.user_ipa_data(user_id,locked_at) VALUES(${userId}::uuid,${NOW})`;
      const response = await post("admin-login", { token: process.env.ADMIN_LOGIN_TOKEN }, newBrowserCookie());
      expect(response.status).toBe(403);
      expect((await sql`SELECT source,status,admin FROM auth.users WHERE id=${userId}::uuid`)[0]).toEqual({
        source: "freeipa",
        status: "locked",
        admin: false,
      });
      expect((await sql`SELECT locked_at FROM auth.user_ipa_data WHERE user_id=${userId}::uuid`)[0]?.locked_at).not.toBeNull();
      expect(await sql`SELECT sid FROM auth.session_families WHERE user_id=${userId}::uuid AND revoked_at IS NULL`).toHaveLength(0);
    } finally {
      await sql`UPDATE auth.users SET uid=${`browser-route-${userId}`} WHERE id=${userId}::uuid`;
      if (before) await sql`UPDATE auth.users SET uid='admin' WHERE id=${before.id}::uuid`;
      if (originalToken === undefined) delete process.env.ADMIN_LOGIN_TOKEN;
      else process.env.ADMIN_LOGIN_TOKEN = originalToken;
    }
  });

  test("Cloud Login start for an unknown identifier stores no browser or country for any account", async () => {
    const [before] = await sql<{ browsers: number; countries: number }[]>`SELECT
      (SELECT count(*)::int FROM auth.known_browsers) AS browsers,
      (SELECT count(*)::int FROM auth.sign_in_countries) AS countries`;
    const create = spyOn(session, "create");
    try {
      const response = await post(
        "app-approval/v1/login/start",
        { identifier: "unknown-browser-fixture@example.test", category: "login" },
        newBrowserCookie(),
      );
      expect(response.status).toBe(202);
      expect(create).not.toHaveBeenCalled();
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(
        await sql<{ browsers: number; countries: number }[]>`SELECT
        (SELECT count(*)::int FROM auth.known_browsers) AS browsers,
        (SELECT count(*)::int FROM auth.sign_in_countries) AS countries`,
      ).toEqual([before!]);
    } finally {
      create.mockRestore();
    }
  });
});
