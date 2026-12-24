import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { databaseSuite } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import "../../../../scripts/fixtures/authorization-preload";
import adminSettings from "../api/admin-core-settings";
import { createAppApprovalRoutes } from "../api/app-approval";
import { createAuthRoutes } from "../api/auth";
import { type AuthContext, auth } from "../server";
import { appApproval } from "./app-approval";
import { authFlows } from "./auth-flows";
import { createIdentityPublicRoutes } from "./identity";
import { legalConsent } from "./legal-consent";
import { session } from "./session";
import { buildProjectedUser, loadCurrentUser } from "./session/user";
import * as settings from "./settings";
import { webauthn } from "./webauthn";

const suite = databaseSuite();
const issuer = "http://localhost:3000";
let server: ReturnType<typeof Bun.serve>;
let router: Hono<AuthContext>;
let userId: string;
const unused = async (): Promise<never> => {
  throw new Error("No emails in this fixture");
};
const headers = (token: string) => ({ Authorization: `Bearer ${token}`, Origin: issuer, "Content-Type": "application/json" });
const issue = async () => {
  const response = await router.request("/issue", { method: "POST" });
  expect(response.status).toBe(200);
  return (await response.json()).token as string;
};
const accept = async (token: string, body: unknown, origin = issuer) =>
  router.request("/api/auth/legal-consent", {
    method: "POST",
    headers: { ...headers(token), Origin: origin },
    body: JSON.stringify(body),
  });

/** Waits until another connection waits for a lock that the connection `holder` holds. */
const waitsFor = async (holder: number) => {
  const deadline = Date.now() + 10_000;
  while (true) {
    const [row] = await sql<{ count: number }[]>`SELECT COUNT(*)::int AS count FROM pg_stat_activity
      WHERE wait_event_type = 'Lock' AND ${holder} = ANY(pg_blocking_pids(pid))`;
    if (row && row.count > 0) return;
    if (Date.now() >= deadline) throw new Error(`No connection waits for connection ${holder}`);
    await Bun.sleep(25);
  }
};

suite("first-login legal acceptance (isolated Postgres and Valkey)", () => {
  beforeAll(async () => {
    for (const name of ["auth", "app-approval", "audit", "settings", "logging"])
      await (await import(`../../../../apps/cloud/services/core/src/migrate/core/${name}.ts`)).migrate();
    await settings.set("app.url", issuer);
    await settings.set("legal.terms.content", "Fixture terms");
    await settings.set("legal.privacy.content", "Fixture privacy");
    await settings.set("security.rate_limit_per_second", 1000);
    router = new Hono<AuthContext>()
      .route("/", createIdentityPublicRoutes())
      .route(
        "/api/auth",
        createAuthRoutes({
          sendMagicLink: unused,
          sendIpaLoginHint: unused,
          sendPasswordReset: unused,
          sendNewBrowserSignIn: async () => {},
        }),
      )
      .route("/api/auth/app-approval/v1", createAppApprovalRoutes({ notify: async () => {} }))
      .post("/issue", async (c) => c.json({ token: await session.create(c, userId, { method: "password", notify: async () => {} }) }))
      .get("/protected", auth.requireRole("authenticated"), (c) => c.json({ id: c.get("user").id }))
      .get("/pending", async (c) => c.json({ pending: !!(await legalConsent.pending(c)) }));
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: router.fetch });
    process.env.CLOUD_IDENTITY_JWKS_ORIGIN = `http://127.0.0.1:${server.port}`;
  });
  afterAll(async () => {
    await server?.stop(true);
  });

  test("all categories: new session cannot authorize until explicit acceptance; a later login is unrestricted", async () => {
    for (const category of ["guest", "login", "freeipa"] as const) {
      userId = crypto.randomUUID();
      await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES
        (${userId}::uuid, ${`consent-${userId}`}, ${category === "freeipa" ? "ipa" : "local"}, ${category === "guest" ? "guest" : "user"})`;
      const token = await issue();
      expect(await session.authenticate(token)).toBeNull();
      expect((await router.request("/protected", { headers: headers(token) })).status).toBe(401);
      expect(await (await router.request("/pending", { headers: headers(token) })).json()).toEqual({ pending: true });
      const { version } = await legalConsent.documents();
      expect((await accept(token, { accepted: false, version })).status).toBe(400);
      expect((await accept(token, { accepted: true, version }, "https://other.example")).status).toBe(403);
      expect((await accept(token, { accepted: true, version: "0".repeat(64) })).status).toBe(409);
      expect(await session.authenticate(token)).toBeNull();
      expect((await accept(token, { accepted: true, version })).status).toBe(204);
      expect((await session.authenticate(token))?.user.id).toBe(userId);
      expect((await router.request("/protected", { headers: headers(token) })).status).toBe(200);
      const [receipt] =
        await sql`SELECT document_version, jsonb_typeof(documents) AS kind FROM auth.legal_acceptances WHERE user_id = ${userId}::uuid`;
      expect(receipt.document_version).toBe(version);
      expect(receipt.kind).toBe("array");
      expect((await session.authenticate(await issue()))?.user.id).toBe(userId);
    }
  });

  test("cancellation, expiry and account revocation cannot be bypassed through consent", async () => {
    userId = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES (${userId}::uuid, ${`pending-${userId}`}, 'local', 'user')`;
    const { version } = await legalConsent.documents();
    const cancelled = await issue();
    expect((await router.request("/api/auth/logout", { method: "POST", headers: headers(cancelled) })).status).toBe(200);
    expect((await accept(cancelled, { accepted: true, version })).status).toBe(401);
    const expired = await issue();
    await sql`UPDATE auth.session_families SET issued_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' WHERE user_id = ${userId}::uuid`;
    expect((await accept(expired, { accepted: true, version })).status).toBe(401);
    const revoked = await issue();
    await session.revokeAllForUser(userId);
    expect((await accept(revoked, { accepted: true, version })).status).toBe(401);
    const disabled = await issue();
    await settings.set("user.category.login.enabled", false);
    try {
      expect((await accept(disabled, { accepted: true, version })).status).toBe(401);
    } finally {
      await settings.set("user.category.login.enabled", true);
    }
    expect(await sql`SELECT user_id FROM auth.legal_acceptances WHERE user_id = ${userId}::uuid`).toHaveLength(0);
  });

  test("a changed document asks again at the next browser sign-in; running sessions keep working", async () => {
    userId = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES (${userId}::uuid, ${`changed-${userId}`}, 'local', 'user')`;
    const first = await issue();
    const agreed = (await legalConsent.documents()).version;
    expect((await accept(first, { accepted: true, version: agreed })).status).toBe(204);
    const [before] = await sql<{ accepted_at: Date }[]>`SELECT accepted_at FROM auth.legal_acceptances WHERE user_id = ${userId}::uuid`;
    await settings.set("legal.terms.content", "Changed fixture terms");
    try {
      const { version } = await legalConsent.documents();
      // the sign-in that runs keeps working; the next ones wait, although an acceptance of the old version exists
      expect((await session.authenticate(first))?.user.id).toBe(userId);
      const next = await issue();
      const other = await issue();
      expect(await session.authenticate(next)).toBeNull();
      expect((await router.request("/protected", { headers: headers(next) })).status).toBe(401);
      expect(await (await router.request("/pending", { headers: headers(next) })).json()).toEqual({ pending: true });
      expect(await (await router.request("/pending", { headers: headers(first) })).json()).toEqual({ pending: false });
      // the review names what changed since the acceptance; a note written after it says what is new
      await settings.set("legal.terms.changes", "- Groups get 50 GB\n\nTrash keeps 30 days ");
      const review = await legalConsent.review(userId);
      expect(review.acceptedAt?.getTime()).toBe(before!.accepted_at.getTime());
      expect(review.documents.map((document) => [document.kind, document.changed, document.changes])).toEqual([
        ["terms", true, ["Groups get 50 GB", "Trash keeps 30 days"]],
        ["privacy", false, []],
      ]);
      expect(review.documents[0]?.updatedAt?.getTime()).toBeGreaterThan(before!.accepted_at.getTime());
      // the old version is refused; agreeing to the current one in one browser releases every waiting sign-in
      expect((await accept(next, { accepted: true, version: agreed })).status).toBe(409);
      expect((await accept(next, { accepted: true, version })).status).toBe(204);
      expect((await session.authenticate(next))?.user.id).toBe(userId);
      expect((await session.authenticate(other))?.user.id).toBe(userId);
      expect((await accept(other, { accepted: true, version })).status).toBe(401);
      const [after] = await sql`SELECT document_version FROM auth.legal_acceptances WHERE user_id = ${userId}::uuid`;
      expect(after.document_version).toBe(version);
      // the row keeps the latest acceptance; the audit log keeps each one
      expect(await sql`SELECT 1 FROM audit.events WHERE action = 'auth.legal.accept' AND target_id = ${userId}`).toHaveLength(2);
      expect((await session.authenticate(await issue()))?.user.id).toBe(userId);
      // a note older than the latest acceptance tells of an earlier change
      await settings.set("legal.terms.content", "Changed fixture terms again");
      expect((await legalConsent.review(userId)).documents[0]).toMatchObject({ changed: true, changes: [] });
      expect(await session.authenticate(await issue())).toBeNull();
    } finally {
      await settings.set("legal.terms.content", "Fixture terms");
      await settings.set("legal.terms.changes", "");
    }
  });

  test("an app device's renewal is not held by a change, which cannot show it the documents", async () => {
    userId = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES (${userId}::uuid, ${`device-${userId}`}, 'local', 'user')`;
    expect((await accept(await issue(), { accepted: true, version: (await legalConsent.documents()).version })).status).toBe(204);
    const deviceId = crypto.randomUUID();
    await sql`INSERT INTO auth.pwa_devices (id, user_id, name, platform, auth_epoch, secret_hash, rotated_at)
      SELECT ${deviceId}::uuid, id, 'Fixture phone', 'other', auth_epoch, ${"0".repeat(64)}, now() FROM auth.users WHERE id = ${userId}::uuid`;
    await settings.set("legal.privacy.content", "Changed fixture privacy");
    try {
      const renewal = new Hono().post("/renew", async (c) => {
        const { token } = await session.issueInTransaction(c, async (_tx, renew) => {
          await renew(userId, { ttlSeconds: 3600, pwaDeviceId: deviceId, recordLogin: false });
        });
        return c.json({ token });
      });
      expect((await renewal.request("/renew", { method: "POST" })).status).toBe(200);
      const families = await sql<{ pending: boolean; device: string | null }[]>`
        SELECT legal_pending AS pending, pwa_device_id::text AS device FROM auth.session_families
        WHERE user_id = ${userId}::uuid AND revoked_at IS NULL ORDER BY issued_at`;
      expect(families.find((family) => family.device === deviceId)?.pending).toBe(false);
      expect(await session.authenticate(await issue())).toBeNull();
    } finally {
      await settings.set("legal.privacy.content", "Fixture privacy");
    }
  });

  test("the upgrade releases only sign-ins from before it that an acceptance unlocked, on every run and whatever the clocks say", async () => {
    const migrate = async () => (await import("../../../../apps/cloud/services/core/src/migrate/core/auth.ts")).migrate();
    userId = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES (${userId}::uuid, ${`legacy-${userId}`}, 'local', 'user')`;
    const legacy = await issue();
    // a sign-in from before: no required version; the earlier acceptance wrote its row and left the flag
    await sql`UPDATE auth.session_families SET legal_version = NULL WHERE user_id = ${userId}::uuid`;
    await sql`INSERT INTO auth.legal_acceptances (user_id, session_id, document_version, documents)
      VALUES (${userId}::uuid, ${crypto.randomUUID()}::uuid, 'an-older-version', '[]'::jsonb)`;
    const changedId = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES (${changedId}::uuid, ${`after-${changedId}`}, 'local', 'user')`;
    // an acceptance of older documents, stamped after the sign-in by a clock that runs ahead
    await sql`INSERT INTO auth.legal_acceptances (user_id, accepted_at, session_id, document_version, documents)
      VALUES (${changedId}::uuid, now() + interval '1 hour', ${crypto.randomUUID()}::uuid, 'an-older-version', '[]'::jsonb)`;
    userId = changedId;
    const waiting = await issue();
    expect(await session.authenticate(legacy)).toBeNull();
    expect(await session.authenticate(waiting)).toBeNull();
    await migrate();
    expect((await session.authenticate(legacy))?.user.id).toBeDefined();
    expect(await session.authenticate(waiting)).toBeNull();
    // a second boot changes nothing more
    await migrate();
    expect(await session.authenticate(waiting)).toBeNull();
  });

  // An operator's change of a document that is not yet committed when a person confirms the version they saw: through
  // the administration's save (a stored document, and the first write of one that has no row yet) and through a plain
  // write. The confirmation waits for the change, then is refused, and lets no sign-in through.
  for (const writer of ["admin save", "admin first write", "plain first write"] as const)
    test(`a confirmation during an uncommitted document change (${writer}) waits, is refused and lets nothing through`, async () => {
      const key = writer === "admin save" ? "legal.terms.content" : "legal.privacy.content";
      if (writer !== "admin save") await settings.remove(key);
      userId = crypto.randomUUID();
      await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES (${userId}::uuid, ${`race-${userId}`}, 'local', 'user')`;
      const token = await issue();
      const { version } = await legalConsent.documents();
      // the writer's connection, once it holds the change uncommitted
      const reached = Promise.withResolvers<number>();
      const release = Promise.withResolvers<void>();
      const restores: Array<{ mockRestore(): void }> = [];
      let change: Promise<unknown> = Promise.resolve();
      try {
        if (writer === "plain first write") {
          change = sql.begin(async (tx) => {
            await settings.set(key, "Changed while confirming", tx);
            reached.resolve((await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid);
            await release.promise;
          });
        } else {
          // the real save, held after it wrote the document and before it commits
          const adminId = crypto.randomUUID();
          await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES (${adminId}::uuid, ${`admin-${adminId}`}, 'local', 'user')`;
          const admin = buildProjectedUser({ id: adminId, provider: "local", profile: "user", effective_admin: true });
          const authenticate = session.authenticateRequest;
          const write = settings.set;
          restores.push(
            spyOn(session, "authenticateRequest").mockImplementation(async (c, presented) =>
              presented === "admin-fixture"
                ? { user: admin, data: { userId: adminId, sid: "admin", authEpoch: 0, kind: "web", expiresAt: "2099-01-01T00:00:00.000Z" } }
                : authenticate(c, presented),
            ),
            spyOn(settings, "set").mockImplementation(async (...args) => {
              await write(...args);
              if (args[0] !== key) return;
              reached.resolve((await (args[2] as typeof sql)<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid);
              await release.promise;
            }),
          );
          const [row] = await sql<{ updated_at: Date }[]>`SELECT updated_at FROM settings.entries WHERE key = ${key}`;
          change = Promise.resolve(
            adminSettings.request("/", {
              method: "PUT",
              headers: { "Content-Type": "application/json", Cookie: "session_token=admin-fixture" },
              body: JSON.stringify({
                updates: { [key]: "Changed while confirming" },
                expectedUpdatedAt: { [key]: row?.updated_at.toISOString() ?? null },
              }),
            }),
          ).then((response) => expect(response.status).toBe(204));
        }
        const holder = await reached.promise;
        let settled = false;
        const confirming = accept(token, { accepted: true, version }).then((response) => {
          settled = true;
          return response;
        });
        // the confirmation waits for the writer's locks in the database, then the writer commits
        await waitsFor(holder);
        expect(settled).toBe(false);
        release.resolve();
        await change;
        await settings.invalidateSettingsCache([key]);
        expect((await confirming).status).toBe(409);
        expect(await session.authenticate(token)).toBeNull();
        expect(await sql`SELECT 1 FROM auth.legal_acceptances WHERE user_id = ${userId}::uuid`).toHaveLength(0);
        // the page shows the new version; confirming it goes on
        expect((await accept(token, { accepted: true, version: (await legalConsent.documents()).version })).status).toBe(204);
      } finally {
        release.resolve();
        await change.catch(() => {});
        for (const spy of restores.splice(0)) spy.mockRestore();
        await settings.set("legal.terms.content", "Fixture terms");
        await settings.set("legal.privacy.content", "Fixture privacy");
      }
    });

  // Two administration saves of the same settings and a legal document, one of them without versions for the document
  // (partial or none at all, as a CLI apply may send), held after it wrote its first setting while the other starts:
  // both take the documents' locks first, so neither waits on the other in the opposite order.
  for (const versions of ["partial", "none"] as const)
    test(`two saves of a document, one with ${versions} versions, never wait on each other in opposite order`, async () => {
      const adminId = crypto.randomUUID();
      await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES (${adminId}::uuid, ${`admin-${adminId}`}, 'local', 'user')`;
      const admin = buildProjectedUser({ id: adminId, provider: "local", profile: "user", effective_admin: true });
      const authenticate = session.authenticateRequest;
      const write = settings.set;
      // the first save's connection, once it wrote its first setting
      const first = Promise.withResolvers<number>();
      const release = Promise.withResolvers<void>();
      let held = false;
      const restores = [
        spyOn(session, "authenticateRequest").mockImplementation(async (c, presented) =>
          presented === "admin-fixture"
            ? { user: admin, data: { userId: adminId, sid: "admin", authEpoch: 0, kind: "web", expiresAt: "2099-01-01T00:00:00.000Z" } }
            : authenticate(c, presented),
        ),
        // the first save stops once, right after it wrote its first setting
        spyOn(settings, "set").mockImplementation(async (...args) => {
          await write(...args);
          if (held || args[0] !== "app.name") return;
          held = true;
          first.resolve((await (args[2] as typeof sql)<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid);
          await release.promise;
        }),
      ];
      const stamp = async (key: string) =>
        (await sql<{ updated_at: Date }[]>`SELECT updated_at FROM settings.entries WHERE key = ${key}`)[0]?.updated_at.toISOString() ??
        null;
      const save = (body: unknown) =>
        Promise.resolve(
          adminSettings.request("/", {
            method: "PUT",
            headers: { "Content-Type": "application/json", Cookie: "session_token=admin-fixture" },
            body: JSON.stringify(body),
          }),
        );
      try {
        const updates = { "app.name": "Fixture Cloud", "legal.terms.content": "Fixture terms, saved twice" };
        const all = { "app.name": await stamp("app.name"), "legal.terms.content": await stamp("legal.terms.content") };
        const a = save({ updates, expectedUpdatedAt: versions === "partial" ? { "app.name": all["app.name"] } : {} });
        const holder = await first.promise;
        const b = save({ updates, expectedUpdatedAt: all });
        // the second save waits for a lock the first one holds before the first goes on to its next setting
        await waitsFor(holder);
        release.resolve();
        const [first_, second] = await Promise.all([a, b]);
        // the first goes through; the second either follows it or reports its stale versions, never a failure
        expect(first_.status).toBe(204);
        expect([204, 409]).toContain(second.status);
      } finally {
        release.resolve();
        for (const spy of restores) spy.mockRestore();
        await settings.set("legal.terms.content", "Fixture terms");
      }
    });

  test("two confirmations that both reach the lock record one acceptance, and both are answered as done", async () => {
    userId = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES (${userId}::uuid, ${`twice-${userId}`}, 'local', 'user')`;
    const token = await issue();
    const { version } = await legalConsent.documents();
    // both have found the sign-in waiting before either goes on to the lock
    const pending = legalConsent.pending;
    const both = Promise.withResolvers<void>();
    let arrived = 0;
    const barrier = spyOn(legalConsent, "pending").mockImplementation(async (c) => {
      const found = await pending(c);
      arrived += 1;
      if (arrived === 2) both.resolve();
      await both.promise;
      return found;
    });
    try {
      const answers = await Promise.all([accept(token, { accepted: true, version }), accept(token, { accepted: true, version })]);
      expect(arrived).toBe(2);
      expect(answers.map((answer) => answer.status)).toEqual([204, 204]);
    } finally {
      barrier.mockRestore();
    }
    expect((await session.authenticate(token))?.user.id).toBe(userId);
    expect(await sql`SELECT 1 FROM audit.events WHERE action = 'auth.legal.accept' AND target_id = ${userId}`).toHaveLength(1);
    expect(await sql`SELECT 1 FROM auth.legal_acceptances WHERE user_id = ${userId}::uuid`).toHaveLength(1);
  });

  test("existing unflagged sessions survive the additive upgrade without fabricated acceptance", async () => {
    userId = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES (${userId}::uuid, ${`existing-${userId}`}, 'local', 'user')`;
    const token = await issue();
    await sql`UPDATE auth.session_families SET legal_pending = false WHERE user_id = ${userId}::uuid`;
    expect((await session.authenticate(token))?.user.id).toBe(userId);
    expect(await sql`SELECT user_id FROM auth.legal_acceptances WHERE user_id = ${userId}::uuid`).toHaveLength(0);
    expect(await session.authenticate(await issue())).toBeNull();
  });

  test("email, FreeIPA, passkey and app API completions all issue restricted sessions despite legacy acceptedAgb", async () => {
    userId = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES (${userId}::uuid, ${`api-${userId}`}, 'ipa', 'user')`;
    const user = await loadCurrentUser({ userId });
    if (!user) throw new Error("Missing fixture user");
    // Only the external credential proofs are stubbed. The HTTP handlers,
    // issuance, signed sessions, family lookup and consent enforcement are real.
    const [account] = await sql<Array<{ auth_epoch: string | number }>>`SELECT auth_epoch FROM auth.users WHERE id = ${userId}::uuid`;
    const ipa = spyOn(authFlows.ipa, "login").mockResolvedValue({ ok: true, userId, user, authEpoch: Number(account!.auth_epoch) });
    const email = spyOn(authFlows.magicLink, "verify").mockResolvedValue({
      ok: true,
      userId,
      user,
      email: "fixture@example.test",
      createdGuest: false,
    });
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
          createdAt: new Date().toISOString(),
          lastUsedAt: null,
        },
      },
    });
    const deviceId = crypto.randomUUID();
    const deviceKeys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const jwk = await crypto.subtle.exportKey("jwk", deviceKeys.publicKey);
    const publicKey = { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y };
    await sql`INSERT INTO auth.app_devices(id,issuer,user_id,name,public_key,assisted,enrolled_by)
      VALUES (${deviceId}::uuid,${issuer},${userId}::uuid,'Fixture',${JSON.stringify(publicKey)}::text::jsonb,false,${userId}::uuid)`;
    const [epoch] = await sql<{ auth_epoch: string | number }[]>`SELECT auth_epoch FROM auth.users WHERE id = ${userId}::uuid`;
    const approval = spyOn(appApproval, "consumeLogin").mockResolvedValue({
      userId,
      authEpoch: Number(epoch!.auth_epoch),
      deviceId,
      deviceName: "Jana’s phone",
    });
    await settings.set("freeipa.enable", true);
    await settings.set("user.app_approval.enabled", true);
    try {
      for (const [path, body] of [
        ["login", { username: user.uid, password: "fixture", acceptedAgb: true }],
        ["verify-token", { token: crypto.randomUUID(), acceptedAgb: true }],
        ["passkeys/authentication/verify", { response: {}, acceptedAgb: true }],
        ["app-approval/v1/login/complete", { requestId: crypto.randomUUID(), browserSecret: "a".repeat(42) + "A" }],
      ] as const) {
        const response = await router.request(`/api/auth/${path}`, {
          method: "POST",
          headers: { Origin: issuer, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
        const token = response.headers.get("set-cookie")?.match(/session_token=([^;]+)/)?.[1];
        expect(token).toBeDefined();
        expect(await session.authenticate(token!)).toBeNull();
      }
      expect(await sql`SELECT user_id FROM auth.legal_acceptances WHERE user_id = ${userId}::uuid`).toHaveLength(0);
    } finally {
      ipa.mockRestore();
      email.mockRestore();
      passkey.mockRestore();
      approval.mockRestore();
      await settings.set("freeipa.enable", false);
      await settings.set("user.app_approval.enabled", false);
    }
  });
});
