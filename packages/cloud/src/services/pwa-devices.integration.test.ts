import { afterAll, beforeAll, beforeEach, expect, setSystemTime, test } from "bun:test";
import { Hono } from "hono";
import { z } from "zod";
import { uniqueCallerAddress } from "../../../../scripts/fixtures/caller-address";
import { measureSingleConnectionSql } from "../../../../scripts/fixtures/single-connection-sql";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import "../../../../scripts/fixtures/authorization-preload";
import { defineApp, notification } from "..";
import { createAppApprovalRoutes } from "../api/app-approval";
import meRoutes from "../api/me";
import { createPwaRoutes } from "../api/pwa";
import { createPwaPhoneRoutes } from "../api/pwa-phone";
import { APP_APPROVAL_PATH } from "../contracts/app-approval";
import { PWA_API_PATH, PWA_AUTH_PATH, PWA_LIMITS } from "../contracts/pwa";
import { type AuthContext, auth } from "../server";
import { resolveInvocationAuthority } from "./identity/invocation-actor";
import { invocationAuthorityFromRequest } from "./identity/invocation-authority";
import { revokeIdentitySigningKey } from "./identity/key-ring";
import { invalidateIdentityRuntimeConfig } from "./identity/runtime-config";
import { notifications } from "./notifications";
import { registerNotificationDefinitions } from "./notifications/catalog";
import { toPgUuidArray } from "./postgres";
import { createPwaDeviceService, type PwaDevicePairedNotice, pwaDevices, syncPairingClaimHints } from "./pwa-devices";
import { session } from "./session";
import { requireRecentWebSession } from "./session/recent";
import { createTestAppSession, createTestSession } from "./session/session.test-fixture";
import { SHARED_WORKSTATION_IDLE_SETTING } from "./session/shared-workstation";
import * as settings from "./settings";

// Never migrate or mutate the development installation.
const suite = suiteFor("database", "nats", "valkey");
const ORIGIN = "https://cloud.example.test";

/** A stand-in for Core's "new phone paired" notice: a personal preference, email first, like the real one. */
const noticeApp = defineApp({
  id: "pwa-notice-test",
  name: "Phone notice test",
  icon: "ti ti-device-mobile",
  description: "Fixture for the new-phone notice.",
  baseUrl: "http://pwa-notice-test:3000",
  routes: ["/pwa-notice-test"],
  notifications: {
    paired: notification({
      recipient: "user",
      label: "Paired phones",
      description: "A phone was paired.",
      delivery: { recommended: ["email", "browser"] },
      data: z.object({ name: z.string() }),
      render: ({ name }) => ({ title: `New phone ${name}` }),
    }),
  },
});
const sendNotice = (notice: PwaDevicePairedNotice) =>
  notifications.send(noticeApp.notifications.paired, {
    recipient: { userId: notice.userId },
    data: { name: notice.name },
    idempotencyKey: notice.deviceId,
  });

let shell = true;
/** Notices the completion requests sent; `deliver` becomes a real send where a test needs one. */
let sent: PwaDevicePairedNotice[] = [];
let deliver: (notice: PwaDevicePairedNotice) => Promise<unknown> = async () => {};
const routes = new Hono<AuthContext>()
  .route(PWA_API_PATH, createPwaRoutes({ shellAvailable: () => shell }))
  .route(
    PWA_AUTH_PATH,
    createPwaPhoneRoutes({
      shellAvailable: () => shell,
      notify: async (notice) => {
        sent.push(notice);
        return deliver(notice);
      },
    }),
  )
  .route("/api/me", meRoutes)
  .route(APP_APPROVAL_PATH, createAppApprovalRoutes({ notify: async () => {} }))
  // Another application's validator: the ordinary auth middleware of any app.
  .get("/pwa/probe", auth.requireRole("authenticated"), (c) =>
    c.json({ userId: c.get("user").id, kind: c.get("sessionKind"), roles: c.get("user").roles }),
  )
  .get("/api/probe", auth.requireRole("authenticated"), (c) => c.json({ userId: c.get("user").id, kind: c.get("sessionKind") }));

/** One cookie jar: a phone's Home Screen app, or a browser. Honours paths, Max-Age=0 and deletion. */
class Jar {
  readonly cookies = new Map<string, { value: string; path: string; attributes: string }>();
  constructor(initial: Record<string, string> = {}) {
    for (const [name, value] of Object.entries(initial)) this.cookies.set(name, { value, path: "/", attributes: "" });
  }
  header(path: string) {
    return [...this.cookies]
      .filter(([, cookie]) => cookie.path === "/" || path === cookie.path || path.startsWith(`${cookie.path}/`))
      .map(([name, cookie]) => `${name}=${cookie.value}`)
      .join("; ");
  }
  store(response: Response) {
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split(";").map((part) => part.trim());
      const [name, ...rest] = pair!.split("=");
      const value = rest.join("=");
      const path = attributes.find((attribute) => attribute.toLowerCase().startsWith("path="))?.slice(5) ?? "/";
      if (!value || attributes.some((attribute) => /^max-age=0$/i.test(attribute))) this.cookies.delete(name!);
      else this.cookies.set(name!, { value, path, attributes: attributes.join("; ") });
    }
  }
  get(name: string) {
    return this.cookies.get(name)?.value;
  }
}

const call = async (
  jar: Jar,
  method: string,
  path: string,
  options: { body?: unknown; origin?: string | null; headers?: Record<string, string> } = {},
) => {
  const headers: Record<string, string> = { "x-forwarded-for": uniqueCallerAddress(), ...options.headers };
  const cookie = jar.header(path.split("?")[0]!);
  if (cookie) headers.cookie = cookie;
  if (options.origin !== null) headers.origin = options.origin ?? ORIGIN;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const response = await routes.request(path, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  jar.store(response);
  return response;
};
const json = async (response: Response) => (await response.json()) as Record<string, unknown>;
const typed = async <T>(response: Response) => (await response.json()) as T;

const users: string[] = [];
const person = async (options: { admin?: boolean; name?: string } = {}) => {
  const id = crypto.randomUUID();
  await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, admin)
    VALUES (${id}::uuid, ${`pwa-${id}`}, 'local', 'user', ${options.name ?? "Ada Example"}, ${options.admin ?? false})`;
  users.push(id);
  const token = await createTestSession(id);
  const [family] = await sql<
    { sid: string }[]
  >`SELECT sid FROM auth.session_families WHERE user_id = ${id}::uuid ORDER BY issued_at DESC LIMIT 1`;
  return { id, token, sid: family!.sid, web: new Jar({ session_token: token }) };
};
type Person = Awaited<ReturnType<typeof person>>;

const startPairing = async (owner: Person) => {
  const response = await call(owner.web, "POST", `${PWA_API_PATH}/pairings`);
  expect(response.status).toBe(201);
  return typed<{ id: string; secret: string; claimUntil: string; expiresAt: string }>(response);
};
const claim = (phone: Jar, secret: string, platform: "ios" | "android" | "other" = "ios") =>
  call(phone, "POST", `${PWA_AUTH_PATH}/pairings/claim`, { body: { secret, platform }, headers: { "user-agent": "Mozilla/5.0 (iPhone)" } });
const complete = (phone: Jar) => call(phone, "POST", `${PWA_AUTH_PATH}/pairings/complete`);
const confirm = (owner: Person, id: string, code: string) =>
  call(owner.web, "POST", `${PWA_API_PATH}/pairings/${id}/confirm`, { body: { code } });
const renew = (phone: Jar) => call(phone, "POST", `${PWA_AUTH_PATH}/session/renew`);
const probe = (phone: Jar) => call(phone, "GET", "/pwa/probe", { origin: null, headers: { "sec-fetch-mode": "navigate" } });
/** Runs maintenance until no phone of this person waits for its notice; returns the notices it sent them. */
const announce = async (userId: string) => {
  const notices: PwaDevicePairedNotice[] = [];
  for (let run = 0; run < 10; run++) {
    await pwaDevices.maintain(async (notice) => {
      if (notice.userId !== userId) return;
      notices.push(notice);
      await deliver(notice);
    });
    const waiting = await sql`SELECT 1 FROM auth.pwa_devices WHERE user_id = ${userId}::uuid AND notified_at IS NULL`;
    if (!waiting.length) break;
  }
  return notices;
};
const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

/** A complete link pairing with the typed code. */
const pair = async (owner: Person, phone = new Jar(), platform: "ios" | "android" | "other" = "ios") => {
  const started = await startPairing(owner);
  const claimed = await typed<{ code: string }>(await claim(phone, started.secret, platform));
  expect((await confirm(owner, started.id, claimed.code)).status).toBe(204);
  const completed = await complete(phone);
  expect(completed.status).toBe(200);
  const deviceId = phone.get("pwa_device")!.split(".")[0]!;
  return { phone, deviceId, pairingId: started.id };
};

suite("Cloud app pairing and app sessions", () => {
  let previousUrl: unknown;
  beforeAll(async () => {
    previousUrl = await settings.get("app.url");
    await settings.set("app.url", ORIGIN);
    await settings.set("security.rate_limit_per_second", 10000);
    invalidateIdentityRuntimeConfig();
    await registerNotificationDefinitions(noticeApp.meta.id, noticeApp.notifications);
  });
  beforeEach(async () => {
    shell = true;
    sent = [];
    deliver = async () => {};
    for (const category of ["guest", "login", "freeipa"]) await settings.remove(`user.category.${category}.enabled`);
  });
  afterAll(async () => {
    if (typeof previousUrl === "string") await settings.set("app.url", previousUrl);
    invalidateIdentityRuntimeConfig();
    if (users.length) await sql`DELETE FROM auth.users WHERE id = ANY(${toPgUuidArray(users)}::uuid[])`;
  });

  test("pairing confirmation reads a cold initiator policy on its one transaction connection", async () => {
    const [clock] = await sql<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    setSystemTime(clock!.now);
    try {
      const owner = await person();
      for (const cold of [true, false]) {
        const pairing = await startPairing(owner);
        const response = await claim(new Jar(), pairing.secret);
        expect(response.status).toBe(200);
        const claimed = await typed<{ code: string }>(response);
        await settings.invalidateSettingsCache([SHARED_WORKSTATION_IDLE_SETTING]);
        if (!cold) await settings.get(SHARED_WORKSTATION_IDLE_SETTING);
        const statements = await measureSingleConnectionSql(() =>
          pwaDevices.confirmPairing({ userId: owner.id, sid: owner.sid }, pairing.id, claimed.code),
        );
        expect(statements).toHaveLength(cold ? 10 : 9);
        expect(statements.filter((statement) => statement.startsWith("SELECT key, value FROM settings.entries"))).toHaveLength(
          cold ? 1 : 0,
        );
        expect((await sql`SELECT state FROM auth.pwa_pairings WHERE id=${pairing.id}::uuid`)[0]?.state).toBe("confirmed");
      }
    } finally {
      setSystemTime();
    }
  });

  const startFor = (admin: Person, owner: Person) => call(admin.web, "POST", `${PWA_API_PATH}/users/${owner.id}/pairings`);
  const decide = (device: Jar, confirmationToken: string, decision: "confirm" | "reject") =>
    call(device, "POST", `${PWA_AUTH_PATH}/pairings/decision`, { body: { confirmationToken, decision } });
  const adminPairing = async () => {
    const admin = await person({ admin: true, name: "Admin Example" });
    const owner = await person();
    const device = new Jar();
    const started = await typed<{ id: string; secret: string }>(await startFor(admin, owner));
    const claimed = await typed<{ code: string }>(await claim(device, started.secret));
    return { admin, owner, device, started, claimed };
  };

  test("only a fresh administrator web sign-in can start pairing for an active person", async () => {
    const admin = await person({ admin: true });
    const owner = await person();
    expect((await startFor(owner, owner)).status).toBe(403);
    await expect(pwaDevices.startUserPairing({ userId: owner.id, sid: owner.sid, admin: true }, admin.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const app = await createTestAppSession(admin.id);
    expect((await call(new Jar({ pwa_session: app.token }), "POST", `${PWA_API_PATH}/users/${owner.id}/pairings`)).status).toBe(403);
    expect(
      (await call(admin.web, "POST", `${PWA_API_PATH}/users/${owner.id}/pairings`, { headers: { Authorization: "Bearer api-key" } }))
        .status,
    ).toBe(403);
    await sql`UPDATE auth.session_families SET issued_at = now() - interval '11 minutes' WHERE sid = ${admin.sid}::uuid`;
    expect(await json(await startFor(admin, owner))).toMatchObject({ code: "REAUTHENTICATE" });
    await sql`UPDATE auth.session_families SET issued_at = now() WHERE sid = ${admin.sid}::uuid`;
    await sql`UPDATE auth.users SET account_expires = now() - interval '1 minute' WHERE id = ${owner.id}::uuid`;
    const blocked = await startFor(admin, owner);
    expect(blocked.status).toBe(403);
    expect(await json(blocked)).toMatchObject({ code: "ACCOUNT_BLOCKED" });
    await sql`UPDATE auth.users SET account_expires = NULL, profile = 'guest' WHERE id = ${owner.id}::uuid`;
    await settings.set("user.category.guest.enabled", false);
    expect((await startFor(admin, owner)).status).toBe(403);
  });

  test("administrative pairing shares the open pairing limit of the target account", async () => {
    const admin = await person({ admin: true });
    const owner = await person();
    for (let n = 0; n < PWA_LIMITS.pendingPerAccount; n++) expect((await startFor(admin, owner)).status).toBe(201);
    const limited = await startFor(admin, owner);
    expect(limited.status).toBe(429);
    expect(await json(limited)).toMatchObject({ code: "LIMIT_REACHED" });
    expect((await call(owner.web, "POST", `${PWA_API_PATH}/pairings`)).status).toBe(429);
  });

  test("administrative completion keeps the target's active device limit", async () => {
    const { admin, owner, device, started, claimed } = await adminPairing();
    await sql`INSERT INTO auth.pwa_devices (id, user_id, name, platform, auth_epoch, secret_hash, rotated_at)
      SELECT gen_random_uuid(), u.id, 'Existing device', 'other', u.auth_epoch, ${"0".repeat(64)}, now()
      FROM auth.users u CROSS JOIN generate_series(1, ${PWA_LIMITS.devicesPerAccount}) WHERE u.id = ${owner.id}::uuid`;
    await confirm(admin, started.id, claimed.code);
    const shown = await typed<{ confirmationToken: string }>(await complete(device));
    expect((await decide(device, shown.confirmationToken, "confirm")).status).toBe(204);
    const result = await complete(device);
    expect(result.status).toBe(429);
    expect(await json(result)).toMatchObject({ code: "LIMIT_REACHED" });
    expect(device.get("pwa_device")).toBeUndefined();
    expect(sent).toEqual([]);
  });

  test("three wrong administrator codes end the pairing and issue no device", async () => {
    const { admin, owner, device, started, claimed } = await adminPairing();
    for (const left of [2, 1, 0]) {
      const response = await confirm(admin, started.id, wrong(claimed.code));
      expect(response.status).toBe(left ? 409 : 410);
      expect(await json(response)).toMatchObject({ code: left ? "WRONG_CODE" : "EXPIRED", attemptsLeft: left });
    }
    expect((await complete(device)).status).toBe(410);
    expect(await pwaDevices.listUserDevices({ userId: admin.id, admin: true }, owner.id)).toEqual([]);
  });

  test("the claimed device must fetch and explicitly accept its own post-code confirmation before credentials exist", async () => {
    const { admin, owner, device, started, claimed } = await adminPairing();
    expect((await decide(device, "A".repeat(43), "confirm")).status).toBe(403);
    expect((await confirm(owner, started.id, claimed.code)).status).toBe(404);
    expect((await confirm(admin, started.id, claimed.code)).status).toBe(204);
    const status = await json(await call(admin.web, "GET", `${PWA_API_PATH}/pairings/${started.id}`));
    expect(status).toMatchObject({ state: "awaiting_device" });
    expect(status).not.toHaveProperty("confirmationToken");
    expect(status).not.toHaveProperty("code");
    const prompt = await complete(device);
    expect(prompt.status).toBe(202);
    expect(prompt.headers.getSetCookie().some((c) => c.startsWith("pwa_device=") || c.startsWith("pwa_session="))).toBeFalse();
    const shown = await typed<{ confirmationToken: string; state: string; account: { name: string }; administrator: { name: string } }>(
      prompt,
    );
    expect(shown).toMatchObject({
      state: "confirmation_required",
      account: { name: "Ada Example" },
      administrator: { name: "Admin Example" },
    });
    expect(device.get("pwa_device")).toBeUndefined();
    expect(sent).toEqual([]);
    expect((await decide(new Jar(), shown.confirmationToken, "confirm")).status).toBe(410);
    const another = await adminPairing();
    expect((await confirm(another.admin, another.started.id, another.claimed.code)).status).toBe(204);
    expect((await decide(another.device, shown.confirmationToken, "confirm")).status).toBe(403);
    const again = await complete(device);
    expect(again.status).toBe(202);
    const latest = await typed<{ confirmationToken: string }>(again);
    expect((await decide(device, shown.confirmationToken, "confirm")).status).toBe(403);
    expect((await decide(device, latest.confirmationToken, "confirm")).status).toBe(204);
    expect((await decide(device, latest.confirmationToken, "confirm")).status).toBe(204);
    deliver = sendNotice;
    expect((await complete(device)).status).toBe(200);
    expect(await json(await probe(device))).toMatchObject({ userId: owner.id, kind: "app" });
    const deviceId = device.get("pwa_device")!.split(".")[0]!;
    expect(sent).toEqual([expect.objectContaining({ deviceId, userId: owner.id, pairedBy: { userId: admin.id, name: "Admin Example" } })]);
    const notices = await sql<{ recipient_user_id: string }[]>`SELECT recipient_user_id FROM notifications.events
      WHERE definition_id = ${noticeApp.notifications.paired.id} AND idempotency_key = ${deviceId}`;
    expect(notices).toEqual([{ recipient_user_id: owner.id }]);
    expect(await pwaDevices.listUserDevices({ userId: admin.id, admin: true }, admin.id)).toEqual([]);
    const events = await sql<{ action: string; actor_user_id: string; metadata: Record<string, unknown> }[]>`
      SELECT action, actor_user_id, metadata FROM audit.events
      WHERE target_id IN (${started.id}, ${deviceId}) AND action IN ('auth.pwa.pairing.start', 'auth.pwa.pairing.confirm', 'auth.pwa.pairing.device_confirm', 'auth.pwa.device.enroll')`;
    expect(events).toHaveLength(4);
    for (const event of events) {
      expect(event.actor_user_id).toBe(event.action === "auth.pwa.pairing.device_confirm" ? owner.id : admin.id);
      expect(event.metadata).toMatchObject({ targetUserId: owner.id, administratorUserId: admin.id });
    }
  });

  test("rejecting on the device pairs nothing and audits both identities", async () => {
    const { admin, owner, device, started, claimed } = await adminPairing();
    await confirm(admin, started.id, claimed.code);
    const shown = await typed<{ confirmationToken: string }>(await complete(device));
    expect((await decide(device, shown.confirmationToken, "reject")).status).toBe(204);
    expect((await decide(device, shown.confirmationToken, "reject")).status).toBe(204);
    expect((await decide(device, shown.confirmationToken, "confirm")).status).toBe(409);
    expect(await json(await complete(device))).toEqual({ state: "rejected" });
    expect(await json(await call(admin.web, "GET", `${PWA_API_PATH}/pairings/${started.id}`))).toMatchObject({ state: "rejected" });
    expect(device.get("pwa_device")).toBeUndefined();
    expect(device.get("pwa_session")).toBeUndefined();
    expect(await pwaDevices.listUserDevices({ userId: admin.id, admin: true }, owner.id)).toEqual([]);
    expect(sent).toEqual([]);
    const [event] = await sql<
      { actor_user_id: string; metadata: Record<string, unknown> }[]
    >`SELECT actor_user_id, metadata FROM audit.events WHERE target_id = ${started.id} AND action = 'auth.pwa.pairing.reject'`;
    expect(event).toMatchObject({ actor_user_id: owner.id, metadata: { targetUserId: owner.id, administratorUserId: admin.id } });
  });

  test("device acceptance stops working when the administrator signs out or loses the role, or the target expires", async () => {
    for (const change of ["signout", "role", "expiry"] as const) {
      const { admin, owner, device, started, claimed } = await adminPairing();
      await confirm(admin, started.id, claimed.code);
      const shown = await typed<{ confirmationToken: string }>(await complete(device));
      if (change === "signout") await sql`UPDATE auth.session_families SET revoked_at = now() WHERE sid = ${admin.sid}::uuid`;
      if (change === "role") await sql`UPDATE auth.users SET admin = false WHERE id = ${admin.id}::uuid`;
      if (change === "expiry") await sql`UPDATE auth.users SET account_expires = now() - interval '1 minute' WHERE id = ${owner.id}::uuid`;
      expect((await decide(device, shown.confirmationToken, "confirm")).status).toBe(change === "expiry" ? 403 : 410);
      expect(device.get("pwa_device")).toBeUndefined();
    }
  });

  test("a link pairing with the typed code yields a device key and an app session that other apps accept", async () => {
    const owner = await person();
    const phone = new Jar({ session_token: owner.token });
    const started = await startPairing(owner);
    expect(started.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const claimResponse = await claim(phone, started.secret);
    expect(claimResponse.status).toBe(200);
    const claimed = await typed<{ code: string; account: { name: string } }>(claimResponse);
    expect(claimed.account.name).toBe("Ada Example");
    const pairingCookie = phone.cookies.get("pwa_pairing")!;
    expect(pairingCookie.path).toBe("/pwa/_auth/pairings");
    expect(pairingCookie.attributes).toContain("HttpOnly");
    expect(pairingCookie.attributes).toContain("SameSite=Strict");

    // The web never sees the code; the phone waits until the person types it.
    const status = await json(await call(owner.web, "GET", `${PWA_API_PATH}/pairings/${started.id}`, { origin: null }));
    expect(status).toMatchObject({ state: "claimed", device: { name: "iPhone", platform: "ios" }, attemptsLeft: 3 });
    expect(JSON.stringify(status)).not.toContain(claimed.code);
    const waiting = await complete(phone);
    expect(waiting.status).toBe(202);
    expect(await json(waiting)).toMatchObject({ state: "waiting", code: claimed.code });

    expect((await confirm(owner, started.id, claimed.code)).status).toBe(204);
    phone.cookies.set("pwa_last_address", { value: encodeURIComponent("/pwa/spaces?view=mine"), path: "/pwa/", attributes: "" });
    const completed = await complete(phone);
    expect(completed.status).toBe(200);
    expect(phone.get("pwa_last_address")).toBeUndefined();
    expect(completed.headers.get("cache-control")).toBe("no-store");
    expect(completed.headers.get("referrer-policy")).toBe("no-referrer");
    expect(phone.get("pwa_pairing")).toBeUndefined();
    // On iOS the Home Screen app's copy of the Safari session goes.
    expect(phone.get("session_token")).toBeUndefined();
    const device = phone.cookies.get("pwa_device")!;
    expect(device.path).toBe("/pwa/_auth");
    expect(device.attributes).toContain("HttpOnly");
    expect(device.attributes).toContain(`Max-Age=${PWA_LIMITS.idleDays * 86_400}`);
    expect(phone.cookies.get("pwa_session")).toMatchObject({ path: "/" });
    expect(phone.cookies.get("pwa_session")!.attributes).toContain(`Max-Age=${PWA_LIMITS.sessionSeconds}`);

    expect(await json(await probe(phone))).toMatchObject({ userId: owner.id, kind: "app" });
    expect((await call(phone, "GET", "/api/probe", { origin: null })).status).toBe(200);

    const list = await typed<{ items: { id: string; name: string; current: boolean }[] }>(
      await call(owner.web, "GET", `${PWA_API_PATH}/devices`, { origin: null }),
    );
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ name: "iPhone", current: false });

    const audits = await sql<{ action: string; metadata: unknown }[]>`
      SELECT action, metadata FROM audit.events WHERE actor_user_id = ${owner.id}::uuid AND action LIKE 'auth.pwa.%' ORDER BY id`;
    expect(audits.map((row) => row.action)).toEqual(["auth.pwa.pairing.start", "auth.pwa.pairing.confirm", "auth.pwa.device.enroll"]);
    const recorded = JSON.stringify(audits);
    for (const value of [started.secret, claimed.code, device.value, phone.get("pwa_session")!]) expect(recorded).not.toContain(value);
  });

  test("a pending read is held until the phone claims the link, and for one poll interval at most", async () => {
    // First use provisions the topic alongside the publisher; a claim during provisioning would only be seen at the deadline.
    await syncPairingClaimHints.wait(crypto.randomUUID(), AbortSignal.abort());
    const owner = await person();
    const started = await startPairing(owner);
    const path = `${PWA_API_PATH}/pairings/${started.id}`;
    let claimSent = false;
    let answeredBeforeClaim: boolean | undefined;
    const began = performance.now();
    const pending = call(owner.web, "GET", path).then((response) => {
      answeredBeforeClaim = !claimSent;
      return response;
    });
    await Bun.sleep(100);
    expect(answeredBeforeClaim).toBeUndefined();
    claimSent = true;
    expect((await claim(new Jar(), started.secret)).status).toBe(200);
    const response = await pending;
    expect(performance.now() - began).toBeLessThan(4000);
    expect(answeredBeforeClaim).toBe(false);
    expect(response.status).toBe(200);
    expect(await typed<{ state: string; device: { name: string; platform: string } }>(response)).toMatchObject({
      state: "claimed",
      device: { name: "iPhone", platform: "ios" },
    });

    const immediate = performance.now();
    const alreadyClaimed = await call(owner.web, "GET", path);
    expect(performance.now() - immediate).toBeLessThan(1000);
    expect(alreadyClaimed.status).toBe(200);
    expect(await json(alreadyClaimed)).toMatchObject({ state: "claimed" });

    const unclaimed = await startPairing(owner);
    const otherSession = new Jar({ session_token: await createTestSession(owner.id) });
    const denied = performance.now();
    const notFound = await call(otherSession, "GET", `${PWA_API_PATH}/pairings/${unclaimed.id}`);
    expect(performance.now() - denied).toBeLessThan(1000);
    expect(notFound.status).toBe(404);
    expect(await json(notFound)).toMatchObject({ code: "NOT_FOUND" });

    // A silent hint source exercises the poll deadline without waiting five seconds.
    let waitingSignal: AbortSignal | undefined;
    const service = createPwaDeviceService({
      publish: () => {},
      wait: (_id, signal) => {
        waitingSignal = signal;
        return new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      },
    });
    const bounded = performance.now();
    const stillPending = await service.inspectPairing({ userId: owner.id, sid: owner.sid }, unclaimed.id, { ms: 50 });
    const elapsed = performance.now() - bounded;
    expect(elapsed).toBeGreaterThanOrEqual(50);
    expect(elapsed).toBeLessThan(1000);
    expect(stillPending.state).toBe("pending");
    expect(waitingSignal?.aborted).toBe(true);
  });

  test("a held pairing read expires without device details when the initiating web session ends", async () => {
    await syncPairingClaimHints.wait(crypto.randomUUID(), AbortSignal.abort());
    const owner = await person();
    const started = await startPairing(owner);
    const path = `${PWA_API_PATH}/pairings/${started.id}`;
    let answered = false;
    const pending = call(owner.web, "GET", path).then((response) => {
      answered = true;
      return response;
    });
    await Bun.sleep(100);
    expect(answered).toBe(false);
    await session.revoke(owner.token);
    expect((await claim(new Jar(), started.secret)).status).toBe(200);
    const response = await pending;
    expect(response.status).toBe(410);
    const body = await response.text();
    expect(JSON.parse(body)).toMatchObject({ code: "EXPIRED" });
    expect(body).not.toContain("iPhone");
    expect(body).not.toContain('"device"');
  });

  test("without the Cloud app nothing pairs or renews, while removal and sign-out still work", async () => {
    const owner = await person();
    const { phone, deviceId } = await pair(owner);
    shell = false;
    const unavailable = await call(owner.web, "POST", `${PWA_API_PATH}/pairings`);
    expect(unavailable.status).toBe(503);
    expect(await json(unavailable)).toMatchObject({ code: "UNAVAILABLE" });
    expect((await claim(new Jar(), "A".repeat(43))).status).toBe(503);
    expect((await complete(phone)).status).toBe(503);
    expect((await renew(phone)).status).toBe(503);
    expect(phone.get("pwa_device")).toBeDefined();
    const launch = await call(phone, "GET", `${PWA_AUTH_PATH}/session/launch?to=%2Fpwa%2F`, { origin: null });
    expect(launch.headers.get("location")).toBe("/pwa/?pwa=unavailable");
    expect((await call(owner.web, "GET", `${PWA_API_PATH}/devices`, { origin: null })).status).toBe(200);
    expect((await call(phone, "PATCH", `${PWA_AUTH_PATH}/session`, { body: { name: "Work phone" } })).status).toBe(204);
    expect((await call(owner.web, "DELETE", `${PWA_API_PATH}/devices/${deviceId}`)).status).toBe(204);
    expect((await probe(phone)).status).toBe(401);
    expect((await call(phone, "DELETE", `${PWA_AUTH_PATH}/session`)).status).toBe(204);
    expect(phone.get("pwa_device")).toBeUndefined();
  });

  test("transport: Origin from app.url on every non-GET, no forwarded headers, body limit", async () => {
    const jar = new Jar();
    expect((await call(jar, "DELETE", `${PWA_AUTH_PATH}/session`, { origin: null })).status).toBe(403);
    expect((await call(jar, "DELETE", `${PWA_AUTH_PATH}/session`, { origin: "https://evil.example.test" })).status).toBe(403);
    // The gateway's real header shape: plain HTTP inside, the browser's https Origin outside.
    const behindGateway = await call(jar, "DELETE", `${PWA_AUTH_PATH}/session`, {
      headers: { "x-forwarded-proto": "http", "x-forwarded-host": "app-core:3000" },
    });
    expect(behindGateway.status).toBe(204);
    expect(behindGateway.headers.get("vary")).toContain("Origin");
    const big = await call(jar, "POST", `${PWA_AUTH_PATH}/pairings/claim`, {
      body: { secret: "A".repeat(PWA_LIMITS.bodyBytes), platform: "ios" },
    });
    expect(big.status).toBe(400);
    expect(await json(big)).toMatchObject({ code: "INVALID_REQUEST" });
    const owner = await person();
    // API keys and OAuth tokens never manage phones.
    const bearer = await call(owner.web, "GET", `${PWA_API_PATH}/devices`, {
      origin: null,
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(await json(bearer)).toMatchObject({ code: "FORBIDDEN" });
  });

  test("starting needs a recent web sign-in and is capped at five open pairings", async () => {
    const owner = await person();
    await sql`UPDATE auth.session_families SET issued_at = now() - interval '11 minutes' WHERE sid = ${owner.sid}::uuid`;
    expect(await json(await call(owner.web, "POST", `${PWA_API_PATH}/pairings`))).toMatchObject({ code: "REAUTHENTICATE" });
    const fresh = await person();
    for (let index = 0; index < PWA_LIMITS.pendingPerAccount; index += 1) await startPairing(fresh);
    const capped = await call(fresh.web, "POST", `${PWA_API_PATH}/pairings`);
    expect(capped.status).toBe(429);
    expect(await json(capped)).toMatchObject({ code: "LIMIT_REACHED" });
  });

  test("a link can be claimed once and only within its claim window", async () => {
    const owner = await person();
    const started = await startPairing(owner);
    expect((await claim(new Jar(), started.secret)).status).toBe(200);
    const again = await claim(new Jar(), started.secret);
    expect(again.status).toBe(409);
    expect(await json(again)).toMatchObject({ code: "ALREADY_USED" });

    const late = await startPairing(owner);
    await sql`UPDATE auth.pwa_pairings SET claim_until = now() - interval '1 second' WHERE id = ${late.id}::uuid`;
    expect(await json(await claim(new Jar(), late.secret))).toMatchObject({ code: "EXPIRED" });
    expect((await call(owner.web, "GET", `${PWA_API_PATH}/pairings/${late.id}`, { origin: null })).status).toBe(410);
    expect(await json(await claim(new Jar(), "B".repeat(43)))).toMatchObject({ code: "EXPIRED" });
  });

  test("three wrong codes cancel the pairing; only the initiating session may confirm", async () => {
    const owner = await person();
    const phone = new Jar();
    const started = await startPairing(owner);
    const { code } = await typed<{ code: string }>(await claim(phone, started.secret));

    const otherSession = { ...owner, web: new Jar({ session_token: await createTestSession(owner.id) }) };
    expect((await confirm(otherSession, started.id, code)).status).toBe(404);

    const first = await confirm(owner, started.id, wrong(code));
    expect(first.status).toBe(409);
    expect(await json(first)).toMatchObject({ code: "WRONG_CODE", attemptsLeft: 2 });
    expect(await json(await confirm(owner, started.id, wrong(code)))).toMatchObject({ code: "WRONG_CODE", attemptsLeft: 1 });
    const third = await confirm(owner, started.id, wrong(code));
    expect(third.status).toBe(410);
    expect(await json(third)).toMatchObject({ code: "EXPIRED" });
    expect((await confirm(owner, started.id, code)).status).toBe(410);
    expect((await complete(phone)).status).toBe(410);
    expect(phone.get("pwa_pairing")).toBeUndefined();
    const [cancel] = await sql<{ metadata: { reason: string } }[]>`
      SELECT metadata FROM audit.events WHERE action = 'auth.pwa.pairing.cancel' AND target_id = ${started.id}`;
    expect(cancel?.metadata.reason).toBe("wrong_code");
  });

  test("signing out on the web or everywhere voids a running pairing", async () => {
    const owner = await person();
    const phone = new Jar();
    const started = await startPairing(owner);
    const { code } = await typed<{ code: string }>(await claim(phone, started.secret));
    expect((await confirm(owner, started.id, code)).status).toBe(204);
    await session.revoke(owner.token);
    expect(await json(await complete(phone))).toMatchObject({ code: "EXPIRED" });

    const second = await person();
    const secondPhone = new Jar();
    const pending = await startPairing(second);
    await claim(secondPhone, pending.secret);
    await session.revokeAllForUser(second.id);
    expect((await complete(secondPhone)).status).toBe(410);
  });

  test("completion is idempotent and re-pairing in the same app replaces the phone", async () => {
    const owner = await person();
    const started = await startPairing(owner);
    const phone = new Jar();
    const { code } = await typed<{ code: string }>(await claim(phone, started.secret));
    await confirm(owner, started.id, code);
    const pairingCookie = phone.get("pwa_pairing")!;
    expect((await complete(phone)).status).toBe(200);
    const deviceId = phone.get("pwa_device")!.split(".")[0]!;

    // A retry with the app session present: answered again, nothing new.
    const retryJar = new Jar({ pwa_pairing: pairingCookie, pwa_session: phone.get("pwa_session")! });
    expect((await complete(retryJar)).status).toBe(200);
    expect(retryJar.get("pwa_device")).toBeUndefined();
    // The response was lost: same device, new key and session.
    const lost = new Jar({ pwa_pairing: pairingCookie });
    expect((await complete(lost)).status).toBe(200);
    expect(lost.get("pwa_device")!.split(".")[0]).toBe(deviceId);
    expect((await probe(phone)).status).toBe(401);
    expect((await probe(lost)).status).toBe(200);
    expect((await pwaDevices.list({ userId: owner.id })).map((item) => item.id)).toEqual([deviceId]);
    const [recovered] = await sql`SELECT 1 FROM audit.events WHERE action = 'auth.pwa.device.recover' AND target_id = ${deviceId}`;
    expect(recovered).toBeDefined();

    // Two overlapping retries: the phone may keep the first answer although the second one rotated
    // the key again. That key still renews once the rotation grace has passed.
    const first = new Jar({ pwa_pairing: pairingCookie });
    expect((await complete(first)).status).toBe(200);
    expect((await complete(new Jar({ pwa_pairing: pairingCookie }))).status).toBe(200);
    await sql`UPDATE auth.pwa_devices SET rotated_at = now() - interval '2 minutes' WHERE id = ${deviceId}::uuid`;
    expect(await json(await renew(first))).toMatchObject({ renewed: true });
    expect((await probe(first)).status).toBe(200);

    // A retry re-checks the account like the first completion.
    await settings.set("user.category.login.enabled", false);
    try {
      const blocked = await complete(new Jar({ pwa_pairing: pairingCookie }));
      expect(blocked.status).toBe(403);
      expect(await json(blocked)).toMatchObject({ code: "ACCOUNT_BLOCKED" });
    } finally {
      await settings.remove("user.category.login.enabled");
    }

    const again = await pair(owner, first);
    expect(again.deviceId).not.toBe(deviceId);
    expect((await pwaDevices.list({ userId: owner.id })).map((item) => item.id)).toEqual([again.deviceId]);
    const [replaced] = await sql<
      { revocation_reason: string }[]
    >`SELECT revocation_reason FROM auth.pwa_devices WHERE id = ${deviceId}::uuid`;
    expect(replaced?.revocation_reason).toBe("replaced");
  });

  test("a new phone is announced once, before it receives its credentials; renewal and a repeated completion announce nothing", async () => {
    const owner = await person();
    const started = await startPairing(owner);
    const phone = new Jar();
    const { code } = await typed<{ code: string }>(await claim(phone, started.secret, "android"));
    await confirm(owner, started.id, code);
    const pairingCookie = phone.get("pwa_pairing")!;
    const completed = await call(phone, "POST", `${PWA_AUTH_PATH}/pairings/complete`, { headers: { "x-cloud-locale": "de" } });
    expect(completed.status).toBe(200);
    const deviceId = phone.get("pwa_device")!.split(".")[0]!;
    const [device] = await sql<{ created_at: Date; notified_at: Date | null }[]>`
      SELECT created_at, notified_at FROM auth.pwa_devices WHERE id = ${deviceId}::uuid`;

    // The completion request itself sent it: the phone had no app session yet to interfere with.
    expect(sent).toEqual([
      {
        deviceId,
        userId: owner.id,
        name: "Android",
        platform: "android",
        pairedAt: device!.created_at.toISOString(),
        locale: "de",
      },
    ]);
    expect(device!.notified_at).not.toBeNull();
    const notice = JSON.stringify(sent);
    for (const value of [started.secret, code, pairingCookie, phone.get("pwa_device")!, phone.get("pwa_session")!])
      expect(notice).not.toContain(value);
    expect(await announce(owner.id)).toEqual([]);

    // Renewal rotates the key and a lost completion answer recovers the phone: neither is a new phone.
    phone.cookies.delete("pwa_session");
    expect(await json(await renew(phone))).toMatchObject({ renewed: true });
    expect((await complete(new Jar({ pwa_pairing: pairingCookie }))).status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(await announce(owner.id)).toEqual([]);

    // Pairing again in the same app adds a new phone, which is announced.
    const again = await pair(owner, phone);
    expect(sent.map((item) => item.deviceId)).toEqual([deviceId, again.deviceId]);
  });

  test("a paired phone cannot keep its owner from hearing about it", async () => {
    const owner = await person();
    deliver = sendNotice;
    const { phone } = await pair(owner);

    // Each would have hidden or disguised a notice that waited for maintenance.
    const preference = `/api/me/notifications/preferences/${noticeApp.notifications.paired.id}`;
    expect((await call(phone, "PUT", preference, { body: { channels: [] } })).status).toBe(200);
    expect((await call(phone, "PATCH", `${PWA_AUTH_PATH}/session`, { body: { name: "Ada's iPhone" } })).status).toBe(204);
    expect((await call(phone, "DELETE", `${PWA_AUTH_PATH}/session`)).status).toBe(204);
    expect(await announce(owner.id)).toEqual([]);

    const events = await sql<{ id: string; title: string }[]>`
      SELECT id, title FROM notifications.events
      WHERE definition_id = ${noticeApp.notifications.paired.id} AND recipient_user_id = ${owner.id}::uuid`;
    expect(events.map((event) => event.title)).toEqual(["New phone iPhone"]);
    // Routed by the preference that applied before the phone could change it: the person has
    // neither an email address nor a browser endpoint, and has not turned the notice off.
    const deliveries = await sql<{ channel: string; error_code: string | null }[]>`
      SELECT channel, error_code FROM notifications.deliveries WHERE event_id = ${events[0]!.id}::uuid ORDER BY route_priority`;
    expect(deliveries).toEqual([
      { channel: "email", error_code: "no_endpoint" },
      { channel: "browser", error_code: "no_endpoint" },
    ]);
  });

  test("a notice that failed during completion is retried by maintenance, also for a phone removed since", async () => {
    const owner = await person();
    deliver = async () => {
      throw new Error("Notification store unavailable");
    };
    const { phone, deviceId } = await pair(owner);
    const [pending] = await sql<{ notified_at: Date | null }[]>`SELECT notified_at FROM auth.pwa_devices WHERE id = ${deviceId}::uuid`;
    expect(pending?.notified_at).toBeNull();
    expect((await call(phone, "DELETE", `${PWA_AUTH_PATH}/session`)).status).toBe(204);

    deliver = async () => {};
    expect((await announce(owner.id)).map((notice) => notice.deviceId)).toEqual([deviceId]);
    expect(await announce(owner.id)).toEqual([]);
  });

  test("an app of another account and Chrome signed in as someone else are refused", async () => {
    const owner = await person();
    const stranger = await person({ name: "Grace Example" });
    const { phone } = await pair(stranger);
    const started = await startPairing(owner);
    const { code } = await typed<{ code: string }>(await claim(phone, started.secret));
    await confirm(owner, started.id, code);
    const paired = await complete(phone);
    expect(paired.status).toBe(409);
    expect(await json(paired)).toMatchObject({ code: "ALREADY_PAIRED" });

    const android = new Jar({ session_token: stranger.token });
    const second = await startPairing(owner);
    const claimed = await typed<{ code: string }>(await claim(android, second.secret, "android"));
    await confirm(owner, second.id, claimed.code);
    const mismatch = await complete(android);
    expect(await json(mismatch)).toMatchObject({ code: "ACCOUNT_MISMATCH" });
    expect(android.get("session_token")).toBe(stranger.token);
    android.cookies.delete("session_token");
    expect((await complete(android)).status).toBe(200);
  });

  test("blocked and expired accounts cannot pair; at most twenty phones", async () => {
    const owner = await person();
    const started = await startPairing(owner);
    const phone = new Jar();
    const { code } = await typed<{ code: string }>(await claim(phone, started.secret));
    await confirm(owner, started.id, code);
    await settings.set("user.category.login.enabled", false);
    expect(await json(await complete(phone))).toMatchObject({ code: "ACCOUNT_BLOCKED" });
    await settings.remove("user.category.login.enabled");

    const full = await person();
    for (let index = 0; index < PWA_LIMITS.devicesPerAccount; index += 1) await createTestAppSession(full.id);
    const limited = await startPairing(full);
    const limitedPhone = new Jar();
    const claimed = await typed<{ code: string }>(await claim(limitedPhone, limited.secret));
    await confirm(full, limited.id, claimed.code);
    const capped = await complete(limitedPhone);
    expect(capped.status).toBe(429);
    expect(await json(capped)).toMatchObject({ code: "LIMIT_REACHED" });
  });

  test("renewal rotates the device key, keeps the previous key for a missed answer, and never records a web sign-in", async () => {
    const owner = await person();
    const { phone, deviceId } = await pair(owner);
    const [before] = await sql<{ last_login_local: Date }[]>`SELECT last_login_local FROM auth.users WHERE id = ${owner.id}::uuid`;

    expect(await json(await renew(phone))).toMatchObject({ renewed: false });
    const oldKey = phone.get("pwa_device")!;
    const oldSession = phone.get("pwa_session")!;

    // Due: the app session is gone, so Core issues a new family and a new key.
    phone.cookies.delete("pwa_session");
    expect(await json(await renew(phone))).toMatchObject({ renewed: true });
    const newKey = phone.get("pwa_device")!;
    expect(newKey).not.toBe(oldKey);
    expect(phone.get("pwa_session")).not.toBe(oldSession);
    const families = await sql`SELECT sid FROM auth.session_families WHERE pwa_device_id = ${deviceId}::uuid`;
    expect(families.length).toBe(2);
    const [after] = await sql<{ last_login_local: Date }[]>`SELECT last_login_local FROM auth.users WHERE id = ${owner.id}::uuid`;
    expect(after?.last_login_local).toEqual(before!.last_login_local);

    // A parallel request with the previous key within the grace: no action.
    const stale = new Jar({ pwa_device: oldKey });
    expect(await json(await renew(stale))).toMatchObject({ renewed: false });
    // After the grace, the previous key recovers the phone once more, audited.
    await sql`UPDATE auth.pwa_devices SET rotated_at = now() - interval '2 minutes' WHERE id = ${deviceId}::uuid`;
    expect(await json(await renew(stale))).toMatchObject({ renewed: true });
    const [recover] = await sql`SELECT 1 FROM audit.events WHERE action = 'auth.pwa.device.recover' AND target_id = ${deviceId}`;
    expect(recover).toBeDefined();

    // The newest key confirms itself and retires the previous one.
    const latest = new Jar({ pwa_device: stale.get("pwa_device")! });
    expect(await json(await renew(latest))).toMatchObject({ renewed: true });
    expect(latest.get("pwa_device")).not.toBe(stale.get("pwa_device"));
    const confirmed = new Jar({ pwa_device: latest.get("pwa_device")!, pwa_session: latest.get("pwa_session")! });
    expect(await json(await renew(confirmed))).toMatchObject({ renewed: false });
    const replay = await renew(new Jar({ pwa_device: stale.get("pwa_device")! }));
    expect(replay.status).toBe(401);
    expect(await json(replay)).toMatchObject({ code: "UNPAIRED" });

    const unknown = new Jar({ pwa_device: `${deviceId}.${"C".repeat(43)}`, pwa_session: "x" });
    expect((await renew(unknown)).status).toBe(401);
    expect(unknown.get("pwa_device")).toBeUndefined();
    expect(unknown.get("pwa_session")).toBeUndefined();
  });

  test("renewal ends idle, revoked and signed-out phones, revokes phones of expired accounts and pauses blocked ones", async () => {
    const owner = await person();
    const idle = await pair(owner);
    await sql`UPDATE auth.pwa_devices SET rotated_at = now() - interval '151 days' WHERE id = ${idle.deviceId}::uuid`;
    expect(await json(await renew(idle.phone))).toMatchObject({ code: "UNPAIRED" });

    const blocked = await pair(await person());
    await settings.set("user.category.login.enabled", false);
    const response = await renew(blocked.phone);
    expect(await json(response)).toMatchObject({ code: "ACCOUNT_BLOCKED" });
    expect(blocked.phone.get("pwa_device")).toBeDefined();
    await settings.remove("user.category.login.enabled");
    expect((await renew(blocked.phone)).status).toBe(200);

    const expiring = await person();
    const expired = await pair(expiring);
    await sql`UPDATE auth.users SET account_expires = now() - interval '1 minute' WHERE id = ${expiring.id}::uuid`;
    // Without a live app session nothing moved the epoch yet: renewal itself revokes the phone.
    expired.phone.cookies.delete("pwa_session");
    expect((await renew(expired.phone)).status).toBe(401);
    const [row] = await sql<
      { revocation_reason: string }[]
    >`SELECT revocation_reason FROM auth.pwa_devices WHERE id = ${expired.deviceId}::uuid`;
    expect(row?.revocation_reason).toBe("account_expired");

    const everywhere = await person();
    const signedOut = await pair(everywhere);
    await session.revokeAllForUser(everywhere.id);
    expect((await probe(signedOut.phone)).status).toBe(401);
    expect((await renew(signedOut.phone)).status).toBe(401);
    const [revoke] = await sql<{ metadata: { reason: string } }[]>`
      SELECT metadata FROM audit.events WHERE action = 'auth.pwa.device.revoke' AND target_id = ${signedOut.deviceId}`;
    expect(revoke?.metadata.reason).toBe("sign_out_everywhere");
  });

  test("launch renews and returns to the page, or leads to the right state", async () => {
    const owner = await person();
    const { phone } = await pair(owner);
    phone.cookies.delete("pwa_session");
    const launch = (jar: Jar, to = "/pwa/spaces?view=today") =>
      call(jar, "GET", `${PWA_AUTH_PATH}/session/launch?to=${encodeURIComponent(to)}`, { origin: null });
    const renewed = await launch(phone);
    expect(renewed.status).toBe(302);
    expect(renewed.headers.get("location")).toBe("/pwa/spaces?view=today&pwa_launch=1");
    expect(phone.get("pwa_session")).toBeDefined();
    expect((await launch(phone, "https://evil.example.test/")).headers.get("location")).toBe("/pwa/?pwa_launch=1");
    expect((await launch(phone, "/pwa/_auth/session/renew")).headers.get("location")).toBe("/pwa/?pwa_launch=1");
    expect((await launch(phone, "/pwa//evil.example.test")).headers.get("location")).toBe("/pwa/?pwa_launch=1");
    const unpaired = new Jar();
    expect((await launch(unpaired)).headers.get("location")).toBe("/pwa/?pwa=new");
    expect(unpaired.get("pwa_ended")).toBeUndefined();
    const ended = new Jar({ pwa_device: `${crypto.randomUUID()}.${"D".repeat(43)}` });
    expect((await launch(ended)).headers.get("location")).toBe("/pwa/?pwa=ended");
    expect(ended.get("pwa_device")).toBeUndefined();
    // Only this answer lets the next page delete the app's drafts.
    expect(ended.get("pwa_ended")).toBe("1");
    await settings.set("user.category.login.enabled", false);
    try {
      expect((await launch(phone)).headers.get("location")).toBe("/pwa/?pwa=blocked");
    } finally {
      await settings.remove("user.category.login.enabled");
    }
  });

  test("a rate-limited launch still lands on a page of the app", async () => {
    await settings.set("security.rate_limit_per_second", 1);
    try {
      const address = uniqueCallerAddress();
      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          call(new Jar(), "GET", `${PWA_AUTH_PATH}/session/launch?to=%2Fpwa%2F`, {
            origin: null,
            headers: { "x-forwarded-for": address },
          }),
        ),
      );
      expect(responses.map((response) => response.status)).toEqual([302, 302, 302, 302, 302]);
      expect(responses.map((response) => response.headers.get("location"))).toContain("/pwa/?pwa=unavailable");
    } finally {
      await settings.set("security.rate_limit_per_second", 10000);
    }
  });

  test("renewal names another web account in a shared cookie jar", async () => {
    const owner = await person();
    const other = await person({ name: "Grace Example" });
    const { phone } = await pair(owner, new Jar(), "android");
    phone.cookies.set("session_token", { value: other.token, path: "/", attributes: "" });
    expect(await json(await renew(phone))).toMatchObject({ renewed: false, otherAccount: { name: "Grace Example" } });
  });

  test("renewal concurrent with signing out everywhere does not deadlock", async () => {
    const owner = await person();
    const { phone } = await pair(owner);
    phone.cookies.delete("pwa_session");
    const results = await Promise.all([renew(phone), session.revokeAllForUser(owner.id), renew(phone)]);
    expect([200, 401]).toContain((results[0] as Response).status);
    expect((await renew(new Jar({ pwa_device: phone.get("pwa_device") ?? "" }))).status).toBe(401);
  });

  test("removing, signing out of the app and administrator removal end device and sessions at once", async () => {
    const owner = await person();
    const removed = await pair(owner);
    expect((await call(owner.web, "DELETE", `${PWA_API_PATH}/devices/${removed.deviceId}`)).status).toBe(204);
    expect((await call(owner.web, "DELETE", `${PWA_API_PATH}/devices/${removed.deviceId}`)).status).toBe(204);
    expect((await probe(removed.phone)).status).toBe(401);
    expect((await renew(removed.phone)).status).toBe(401);
    expect((await call(owner.web, "DELETE", `${PWA_API_PATH}/devices/${crypto.randomUUID()}`)).status).toBe(404);

    const unpaired = await pair(owner);
    unpaired.phone.cookies.set("pwa_last_address", { value: "/pwa/spaces?view=mine", path: "/pwa/", attributes: "" });
    unpaired.phone.cookies.set("pwa_pairing", { value: "left-over", path: `${PWA_AUTH_PATH}/pairings`, attributes: "" });
    expect((await call(unpaired.phone, "DELETE", `${PWA_AUTH_PATH}/session`)).status).toBe(204);
    expect(unpaired.phone.get("pwa_session")).toBeUndefined();
    expect(unpaired.phone.get("pwa_pairing")).toBeUndefined();
    expect(unpaired.phone.get("pwa_last_address")).toBeUndefined();
    const [row] = await sql<
      { revocation_reason: string }[]
    >`SELECT revocation_reason FROM auth.pwa_devices WHERE id = ${unpaired.deviceId}::uuid`;
    expect(row?.revocation_reason).toBe("unpaired");

    const admin = await person({ admin: true });
    const administered = await pair(owner);
    await expect(pwaDevices.listUserDevices({ userId: owner.id, admin: false }, owner.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await pwaDevices.listUserDevices({ userId: admin.id, admin: true }, owner.id)).map((item) => item.id)).toEqual([
      administered.deviceId,
    ]);
    expect(await pwaDevices.revokeUserDevice({ userId: admin.id, admin: true }, owner.id, administered.deviceId)).toEqual({
      revoked: true,
    });
    expect(await pwaDevices.revokeUserDevice({ userId: admin.id, admin: true }, owner.id, administered.deviceId)).toEqual({
      revoked: false,
    });
    expect((await probe(administered.phone)).status).toBe(401);
  });

  test("maintenance revokes phones of expired accounts; extending the account does not revive them", async () => {
    const owner = await person();
    const { phone, deviceId } = await pair(owner);
    await sql`UPDATE auth.users SET account_expires = now() - interval '1 minute' WHERE id = ${owner.id}::uuid`;
    await sql`UPDATE auth.pwa_pairings SET expires_at = now() - interval '1 minute' WHERE user_id = ${owner.id}::uuid`;
    await pwaDevices.maintain(async () => {});
    const [device] = await sql<
      { revocation_reason: string }[]
    >`SELECT revocation_reason FROM auth.pwa_devices WHERE id = ${deviceId}::uuid`;
    expect(device?.revocation_reason).toBe("account_expired");
    expect((await sql`SELECT 1 FROM auth.pwa_pairings WHERE user_id = ${owner.id}::uuid`).length).toBe(0);
    await sql`UPDATE auth.users SET account_expires = NULL WHERE id = ${owner.id}::uuid`;
    expect((await renew(phone)).status).toBe(401);
  });

  test("an app session cannot create authority that outlives the phone and never acts as administrator", async () => {
    const admin = await person({ admin: true });
    const { phone } = await pair(admin);
    const appSession = await session.authenticate(phone.get("pwa_session")!);
    expect(appSession?.data).toMatchObject({ kind: "app" });
    expect(appSession?.user.roles).not.toContain("admin");
    expect((await session.authenticate(admin.token))?.user.roles).toContain("admin");
    expect(await json(await probe(phone))).toMatchObject({ kind: "app" });

    const webOnly = async (method: string, path: string, body?: unknown) => {
      const response = await call(phone, method, path, { body });
      expect([path, response.status]).toEqual([path, 403]);
      expect(await json(response)).toMatchObject({
        code:
          path === "/api/me/service-accounts" || path.startsWith("/api/me/passkeys/registration/")
            ? "BROWSER_SIGN_IN_REQUIRED"
            : "FORBIDDEN",
      });
    };
    await webOnly("POST", "/api/me/service-accounts", { access: "own", name: "From the phone" });
    await webOnly("POST", "/api/me/passkeys/registration/start");
    await webOnly("POST", "/api/me/password", { currentPassword: "x".repeat(12), newPassword: "y".repeat(12) });
    await webOnly("DELETE", "/api/me");
    await webOnly("POST", "/api/me/mandates", {
      ownerAppId: "spaces",
      workloadType: "sync",
      workloadId: "one",
      policy: { version: 1, operations: [] },
    });
    await webOnly("POST", "/api/me/notifications/browser/endpoints", {
      subscription: { endpoint: "https://push.example.test/x", keys: { p256dh: "a", auth: "b" } },
    });
    await webOnly("POST", `${APP_APPROVAL_PATH}/manage/pairings/start`, {});
    await webOnly("PATCH", "/api/me", { ipa: { sshPublicKeys: ["ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKeyOnly phone"] } });
    // Pairing phones needs the web; a new sign-in in the app would not help.
    await webOnly("GET", `${PWA_API_PATH}/devices`);
    // Reading and ordinary profile changes stay possible.
    expect((await call(phone, "GET", "/api/me/service-accounts", { origin: null })).status).toBe(200);
    expect((await call(phone, "PATCH", "/api/me", { body: { displayName: "Ada on the phone" } })).status).toBe(200);

    // Recent sign-in never counts for app families.
    await expect(
      sql.begin((tx) =>
        requireRecentWebSession(tx, { userId: admin.id, sid: appSession!.data.sid }, 600, (code) => {
          throw new Error(code);
        }),
      ),
    ).rejects.toThrow("REAUTHENTICATE");

    // Invocations made for an app session carry its kind; the callee drops the administrator role.
    const authority = invocationAuthorityFromRequest({
      actor: { kind: "user", user: appSession!.user, sessionKind: "app" },
      accessSubject: { type: "user", userId: admin.id },
      credentialKind: "session",
      scopes: [],
    });
    expect(authority.session_kind).toBe("app");
    const now = Math.floor(Date.now() / 1000);
    const resolved = await resolveInvocationAuthority({
      ...authority,
      iss: ORIGIN,
      aud: "app:spaces",
      token_use: "invocation",
      act: { sub: "app:assistant" },
      op: "query:x",
      schema_hash: null,
      ver: 1,
      jti: crypto.randomUUID(),
      iat: now,
      nbf: now,
      exp: now + 60,
    } as Parameters<typeof resolveInvocationAuthority>[0]);
    expect(resolved?.actor.kind === "user" && resolved.actor.user.roles).not.toContain("admin");
    // The callee knows the actor works through the app, so its own web-only rules apply too.
    expect(resolved?.actor).toMatchObject({ kind: "user", sessionKind: "app" });
  });

  test("web sign-out revokes only the web family", async () => {
    const owner = await person();
    const { phone } = await pair(owner, new Jar({ session_token: owner.token }), "android");
    const both = new Jar({ session_token: owner.token, pwa_session: phone.get("pwa_session")! });
    const logout = new Hono().post("/logout", async (c) => {
      await session.delete(c);
      return c.body(null, 204);
    });
    both.store(await logout.request("/logout", { method: "POST", headers: { cookie: both.header("/") } }));
    expect(both.get("session_token")).toBeUndefined();
    expect(await session.authenticate(owner.token)).toBeNull();
    expect((await probe(phone)).status).toBe(200);
  });

  test("an emergency signing-key revocation ends app sessions; the phone gets a new one at its next start", async () => {
    const owner = await person();
    const { phone } = await pair(owner);
    const [family] = await sql<{ signing_kid: string }[]>`
      SELECT signing_kid FROM auth.session_families WHERE user_id = ${owner.id}::uuid AND pwa_device_id IS NOT NULL LIMIT 1`;
    await revokeIdentitySigningKey({ kid: family!.signing_kid, reason: "pwa integration test" });
    expect((await probe(phone)).status).toBe(401);
    expect(await json(await renew(phone))).toMatchObject({ renewed: true });
    expect((await probe(phone)).status).toBe(200);
  });
});
