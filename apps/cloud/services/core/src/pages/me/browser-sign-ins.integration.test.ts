import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import { coreSettings, serviceAccountCredentials } from "@k2b/cloud/services";
import { prepareIdentitySigner } from "@k2b/cloud/services/identity/key-ring";
import { getIdentityRuntimeConfig } from "@k2b/cloud/services/identity/runtime-config";
import { session } from "@k2b/cloud/services/session";
import { createTestAppSession, createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { Hono } from "hono";
import { decodeJwt, SignJWT } from "jose";
import { suiteFor, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";
// a real Core identity authority, so the fixture can sign in with a browser session
import "../../../../../../../scripts/fixtures/authorization-preload";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";

// Who sees the list of browsers, through Core's own pages router with its real sign-in checks: only the person, and only
// with a sign-in in a browser.
const root = mkdtempSync(join(tmpdir(), "core-browser-sign-ins-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { createPagesRouter } = await import("../create");
const issuer = "http://localhost:3000";

suiteFor(
  "database",
  "nats",
  "valkey",
)("who sees the browsers of an account", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let settings: ReturnType<typeof spyOn<typeof coreSettings, "get">>;
  const anna = crypto.randomUUID();
  const admin = crypto.randomUUID();
  const chris = crypto.randomUUID();
  let router: Hono;
  beforeAll(async () => {
    database = await useMigratedDatabase("core_browser_sign_ins");
    settings = spyOn(coreSettings, "get").mockImplementation(
      async (key) => (key === "app.name" ? "Cloud" : key === "app.url" ? issuer : undefined) as never,
    );
    for (const [id, uid] of [
      [anna, "asommer"],
      [admin, "bberg"],
      [chris, "cklein"],
    ])
      await sql`INSERT INTO auth.users(id, uid, provider, profile, display_name, admin) VALUES (${id!}::uuid, ${uid!}, 'local', 'user', ${uid!}, ${id === admin})`;
    await sql`UPDATE auth.device_trust_state SET started_at = now() - interval '30 days'`;
    // Each city stands on one account only, so a page that shows it shows that account's list.
    for (const [id, city, age] of [
      [anna, "Annastadt", 2],
      [anna, "Annadorf", 60],
      [admin, "Bertberg", 2],
      [chris, "Christal", 2],
    ] as const)
      await sql`INSERT INTO auth.known_browsers(user_id, browser_hash, browser, os, country, city, first_seen_at, last_seen_at,
          sign_in_method, sign_in_method_at, notice)
        SELECT ${id}::uuid, decode(md5(${city}) || md5(${city}), 'hex'), 'firefox', 'windows', 'DE', ${city}, at, at, 'email_code', at,
          '{"device":"secret-notice"}'::jsonb
        FROM (SELECT now() - make_interval(days => ${age}) AS at) AS time`;
    router = new Hono()
      .use("*", async (c, next) => {
        c.set("runtime" as never, { apps: [] } as never);
        await next();
      })
      .route("/", createPagesRouter() as never);
  }, 180_000);
  afterAll(async () => {
    settings?.mockRestore();
    await database?.drop();
  });

  const cities = ["Annastadt", "Annadorf", "Bertberg"];
  const view = async (path: string, headers: Record<string, string>) => {
    const response = await router.request(`${issuer}${path}`, { headers });
    const html = await response.text();
    return { status: response.status, html, shows: cities.filter((city) => html.includes(city)) };
  };
  const cookies = (token: string) => ({ Cookie: `cloud.locale=en; session_token=${token}` });

  test("a person sees their own browsers in a browser sign-in, an administrator no others, whatever the address asks", async () => {
    const own = await view("/me/security", cookies(await createTestSession(anna)));
    expect(own.status).toBe(200);
    expect(own.shows).toEqual(["Annastadt", "Annadorf"]);
    expect(own.html).toContain("Email code");
    expect(own.html).toContain("Sign out everywhere else");
    // neither the hash, nor the row's id, nor the notice
    expect(own.html).not.toContain("secret-notice");
    const stored = await sql<{ id: string; hash: string; base64: string }[]>`
      SELECT id, encode(browser_hash, 'hex') AS hash, encode(browser_hash, 'base64') AS base64 FROM auth.known_browsers WHERE user_id = ${anna}::uuid`;
    for (const { id, hash, base64 } of stored) for (const secret of [id, hash, base64]) expect(own.html).not.toContain(secret);

    const other = await createTestSession(admin);
    for (const query of ["", `?user=${anna}`, `?userId=${anna}`, `?id=${anna}`]) {
      const seen = await view(`/me/security${query}`, cookies(other));
      expect([seen.status, seen.shows]).toEqual([200, ["Bertberg"]]);
    }
    expect((await view(`/admin/people/${anna}`, cookies(other))).shows).toEqual([]);
  }, 60_000);

  test("no other page of the account carries the list", async () => {
    const token = await createTestSession(anna);
    for (const path of ["/me", "/me/security?view=keys", "/me/notifications", "/me/activity", "/me/activity?kind=sign-ins"])
      expect([path, (await view(path, cookies(token))).shows]).toEqual([path, []]);
  }, 60_000);

  test("an API key, a connected program, a bearer session and the mobile app get no list and no way to end the others", async () => {
    const token = await createTestSession(anna);
    const sid = String(decodeJwt(token).sid);
    const user = (await session.authenticate(token))!.user;
    const key = await serviceAccountCredentials.createUserApiToken({ user, browserSignIn: { userId: anna, sid }, name: "Script" });
    if (!key.ok) throw new Error("Cannot create fixture key");
    const signer = await prepareIdentitySigner("oauth");
    const [row] = await sql<{ auth_epoch: string }[]>`SELECT auth_epoch FROM auth.users WHERE id = ${anna}::uuid`;
    const program = await new SignJWT({
      token_use: "access",
      client_id: "cloud-cli",
      id: anna,
      auth_epoch: Number(row!.auth_epoch),
      scope: "read write",
    })
      .setProtectedHeader({ alg: "RS256", kid: signer.kid, typ: "JWT" })
      .setIssuer((await getIdentityRuntimeConfig()).issuer)
      .setAudience("cloud")
      .setSubject(anna)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(signer.key);
    const phone = await createTestAppSession(anna);
    for (const [who, headers] of [
      ["API key", { Authorization: `Bearer ${key.data.token}` }],
      ["connected program", { Authorization: `Bearer ${program}` }],
      ["bearer session", { Authorization: `Bearer ${token}` }],
      ["mobile app", { Cookie: `pwa_session=${phone.token}` }],
      ["mobile app as a browser", cookies(phone.token)],
    ] as const) {
      const seen = await view("/me/security", headers);
      expect([who, seen.shows, seen.html.includes("Sign out everywhere else")]).toEqual([who, [], false]);
    }
  }, 60_000);

  test("this browser stands in the list once, with its sign-in and never as new, also when its cookie does not arrive", async () => {
    const userAgent = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
    const signIn = new Hono().post("/login", async (c) =>
      c.text(await session.create(c, chris, { method: "email_code", notify: async () => {} })),
    );
    // The account agrees to the documents, and a second new browser stands in its list.
    await createTestSession(chris);
    const answer = await signIn.request("/login", { method: "POST", headers: { "User-Agent": userAgent } });
    const token = await answer.text();
    const browserCookie = answer.headers.getSetCookie().find((cookie) => cookie.includes("cloud_browser="))!;
    expect(browserCookie).toContain("SameSite=Strict");
    const open = async (...more: string[]) => {
      const { html } = await view("/me/security", { Cookie: [cookies(token).Cookie, ...more].join("; "), "User-Agent": userAgent });
      const first = html.indexOf(">Firefox on Linux<");
      return {
        here: html.match(/>Firefox on Linux</g)?.length,
        first: first !== -1 && first < html.indexOf(">Firefox on Windows<"),
        // the line below its name
        details: html.match(/>This browser · [^<]*</g),
        marks: html.match(/>New</g)?.length,
      };
    };
    const usual = await open(browserCookie.split(";")[0]!);
    // the two other browsers are at most two days old
    expect(usual).toEqual({
      here: 1,
      first: true,
      details: [expect.stringMatching(/Signed in on .* · Sign-in method: Email code/)],
      marks: 2,
    });
    // A link on another site, such as the one in the mail about a new browser, brings the session but not this cookie.
    expect(await open()).toEqual(usual);

    // a browser whose stored sign-in is gone describes itself
    await sql`DELETE FROM auth.known_browsers WHERE user_id = ${chris}::uuid AND browser = 'firefox' AND os = 'linux'`;
    const forgotten = await view("/me/security", { ...cookies(token), "User-Agent": userAgent });
    expect(forgotten.html.match(/>Firefox on Linux</g)).toHaveLength(1);
    expect(forgotten.html.match(/>This browser</g)).toHaveLength(1);
    expect(forgotten.html.indexOf(">Firefox on Linux<")).toBeLessThan(forgotten.html.indexOf(">Firefox on Windows<"));
  }, 60_000);
});
