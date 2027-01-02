import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appAccess, sql } from "@k2b/cloud";
import { type CloudRuntime, PWA_COOKIES } from "@k2b/cloud/contracts";
import { type AuthContext, auth, type RequestAuthority } from "@k2b/cloud/server";
import { accounts, accountsAppService, audit, serviceAccountCredentials, serviceAccounts, weatherService } from "@k2b/cloud/services";
import { Hono } from "hono";
import { SignJWT } from "jose";
import { z } from "zod";
import { compileCapabilities, invokeCompiledCapability } from "../../../packages/cloud/src/_internal/capabilities";
import type { CapabilityDefinitions } from "../../../packages/cloud/src/contracts/capabilities";
import { withRequestSql } from "../../../packages/cloud/src/runtime/request-sql";
import { requireAppAccess } from "../../../packages/cloud/src/server/middleware/app-access";
import { useRegisteredTestApp } from "../../../packages/cloud/src/services/identity/application.test-fixture";
import { prepareIdentitySigner } from "../../../packages/cloud/src/services/identity/key-ring";
import { getIdentityRuntimeConfig } from "../../../packages/cloud/src/services/identity/runtime-config";
import { createTestAppSession, createTestSession } from "../../../packages/cloud/src/services/session/session.test-fixture";
import { useTestSettings } from "../../../packages/cloud/src/services/settings/settings.test-fixture";
import { registerSsrTestPlugin } from "../../../packages/ui/test/ssr-test-plugin";
import { uniqueCallerAddress } from "../../../scripts/fixtures/caller-address";
import { capabilityHttp } from "../../../scripts/fixtures/capability-http";
import { insertCodeAccount } from "../../../scripts/fixtures/code-account";
import { asCore } from "../../../scripts/fixtures/platform";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";
import { stubRailSnapshot } from "../../fixtures/rail-snapshot";

// What belongs to a person in the small apps, and who reaches it. The database, the sign-ins and the middleware are
// real; only the forecast and the place search, which ask other services, are made up.
if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("personal_settings_accounts");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");
const root = mkdtempSync(join(tmpdir(), "personal-settings-accounts-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const APPS = {
  accounts: {
    config: await import("../../../apps/cloud/services/accounts/src/config"),
    mounts: {
      "/api/accounts": (await import("../../../apps/cloud/services/accounts/src/api")).default,
      "/app/accounts": (await import("../../../apps/cloud/services/accounts/src/frontend")).default,
    },
  },
  dashboard: { config: await import("../../../apps/cloud/services/dashboard/src/config"), mounts: {} },
  "ipa-hosts": {
    config: await import("../../../apps/cloud/services/ipa-hosts/src/config"),
    mounts: {
      "/api/ipa-hosts": (await import("../../../apps/cloud/services/ipa-hosts/src/api")).default,
      "/admin/ipa-hosts": (await import("../../../apps/cloud/services/ipa-hosts/src/frontend")).default,
    },
  },
  pwa: {
    config: await import("../../../apps/cloud/services/pwa/src/config"),
    mounts: { "/": (await import("../../../apps/cloud/services/pwa/src/frontend")).shellRoutes },
  },
  tools: {
    config: await import("../../../apps/cloud/services/tools/src/config"),
    mounts: {
      "/tools/api": (await import("../../../apps/cloud/services/tools/src/api")).createToolsApiRouter(),
      "/tools": (await import("../../../apps/cloud/services/tools/src/frontend")).default,
    },
  },
  weather: {
    config: await import("../../../apps/cloud/services/weather/src/config"),
    mounts: {
      "/api/weather": (await import("../../../apps/cloud/services/weather/src/api")).default,
      "/app/weather": (await import("../../../apps/cloud/services/weather/src/frontend")).default,
      "/admin/weather": (await import("../../../apps/cloud/services/weather/src/frontend")).adminPages,
    },
  },
};
type AppId = keyof typeof APPS;
const dashboardApi = (await import("../../../apps/cloud/services/dashboard/src/api")).default;
const { default: dashboardPage } = await import("../../../apps/cloud/services/dashboard/src/frontend/page");
const { weatherCapabilities } = await import("../../../apps/cloud/services/weather/src/capabilities");
const { accountsCapabilities } = await import("../../../apps/cloud/services/accounts/src/capabilities");
const { searchAccounts } = await import("../../../apps/cloud/services/accounts/src/search");
const migrations = [
  (await import("../../../apps/cloud/services/dashboard/src/migrate")).migrate,
  (await import("../../../apps/cloud/services/tools/src/migrate")).migrate,
  (await import("../../../apps/cloud/services/ipa-hosts/src/migrate")).migrate,
];

type Headers = Record<string, string>;
const ORIGIN = "http://cloud.test";

suiteFor(
  "database",
  "valkey",
  "nats",
)("what belongs to a person in the small apps", () => {
  // Every test asks many routes as the same few accounts, and the limit counts them by account.
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  useRegisteredTestApp("weather", appAccess.signedIn());
  useRegisteredTestApp("accounts", appAccess.signedIn());
  const spies: { mockRestore: () => void }[] = [];
  const clouds = new Map<AppId, Hono<AuthContext>>();
  let anna: string;
  let ben: string;

  beforeAll(async () => {
    for (const migrate of migrations) await migrate();
    const now = new Date().toISOString();
    const current = {
      temperature: 8.4,
      icon: "cloudy" as const,
      cloudCover: 85,
      windSpeed: 17,
      windGust: null,
      windDirection: 220,
      humidity: 78,
      precipitation: 0,
      pressure: 1009,
      visibility: 18_500,
      dewPoint: 4.8,
      sunshine: 0,
      stationName: "Ulm",
      timestamp: now,
    };
    spies.push(
      stubRailSnapshot(),
      spyOn(weatherService.forecast, "get").mockResolvedValue({ current, hourly: [], daily: [] }),
      spyOn(weatherService.forecast.current, "get").mockResolvedValue(current),
      spyOn(weatherService.location.city, "list").mockResolvedValue({
        ok: true,
        data: { items: [], page: 1, perPage: 5, total: 0, hasNext: false },
      }),
    );
    for (const id of Object.keys(APPS) as AppId[]) {
      const { config, mounts } = APPS[id];
      const cloud = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
      cloud.use("*", async (c, next) => {
        c.set("runtime", { apps: [] });
        await next();
      });
      // As Cloud starts an application: its entry first, then its own routes.
      cloud.use(
        "*",
        requireAppAccess(config.app.meta, async (c) => c.json({ message: "No entry" }, 403)),
      );
      for (const [path, routes] of Object.entries(mounts)) cloud.route(path, routes as Hono<AuthContext>);
      if (id === "dashboard") {
        const { ssr } = APPS.dashboard.config;
        cloud.route("/api/dashboard", dashboardApi);
        const page = new Hono<AuthContext>();
        page.get("/app/dashboard", auth.requireRole("authenticated", ssr.access), auth.requireUser(ssr.access), ...dashboardPage);
        cloud.route("/", page);
      }
      clouds.set(id, cloud as unknown as Hono<AuthContext>);
    }
    [anna, ben] = [await person("Anna Muster", true), await person("Ben Beispiel", false)];
  });
  afterAll(async () => {
    for (const spy of spies) spy.mockRestore();
    await sql`DELETE FROM auth.users WHERE id IN (${anna}::uuid, ${ben}::uuid)`;
  });

  const person = async (name: string, admin: boolean) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${`personal-${crypto.randomUUID()}`}, 'local', 'user', ${name}, ${admin}) RETURNING id`;
    return row!.id;
  };
  const send = (app: AppId, headers: Headers, method: string, path: string, body?: unknown) => {
    const request = new Request(`${ORIGIN}${path}`, {
      method,
      headers: {
        ...headers,
        "x-forwarded-for": uniqueCallerAddress(),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return withRequestSql(request, async () => clouds.get(app)!.fetch(request));
  };

  const session = async (userId: string): Promise<Headers> => ({
    cookie: `session_token=${await createTestSession(userId)}`,
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-origin",
    origin: ORIGIN,
  });
  const oauth = async (claims: Record<string, unknown>, subject: string, scope: string): Promise<Headers> => {
    const signer = await prepareIdentitySigner("oauth");
    const { issuer } = await getIdentityRuntimeConfig();
    const token = await new SignJWT({ token_use: "access", client_id: "cloud-cli", scope, ...claims })
      .setProtectedHeader({ alg: "RS256", kid: signer.kid, typ: "JWT" })
      .setIssuer(issuer)
      .setAudience("cloud")
      .setSubject(subject)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(signer.key);
    return { authorization: `Bearer ${token}` };
  };
  /** A program that a person connected, with these scopes only. */
  const programOf = async (userId: string, scope: string) => {
    const [row] = await sql<{ epoch: string }[]>`SELECT auth_epoch AS epoch FROM auth.users WHERE id = ${userId}::uuid`;
    return oauth({ id: userId, auth_epoch: Number(row!.epoch) }, userId, scope);
  };
  const keyOf = async (accountId: string, scopes: string[] | null = null): Promise<Headers> => {
    const key = await asCore(() => serviceAccountCredentials.createApiToken({ serviceAccountId: accountId, name: "Key", scopes }));
    if (!key.ok) throw new Error(key.error.message);
    return { authorization: `Bearer ${key.data.token}` };
  };
  const insertAccount = async (query: Promise<{ id: string }[]>) => {
    const [row] = await query;
    if (!row) throw new Error("The account is missing");
    return row.id;
  };
  /** An account with all rights of its person. */
  const allRightsOf = (userId: string, name = "Laptop") =>
    insertAccount(sql`INSERT INTO auth.service_accounts (name, kind, delegated_user_id)
      VALUES (${name}, 'user_delegated', ${userId}::uuid) RETURNING id`);
  const ownOf = (userId: string, name = "Backup") =>
    insertAccount(sql`INSERT INTO auth.service_accounts (name, owned_by_user_id, account_access)
      VALUES (${name}, ${userId}::uuid, 'own') RETURNING id`);
  const accountAt = (appId: string, type: string, id: string) =>
    insertAccount(sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
      VALUES (${`At ${appId}.${type}`}, 'resource_bound', ${appId}, ${type}, ${id}) RETURNING id`);
  const ofTheOrganization = async (name = `Import ${crypto.randomUUID()}`) => {
    const account = await serviceAccounts.createStandalone({ name });
    if (!account.ok) throw new Error(account.error.message);
    return account.data.id;
  };

  /**
   * Everybody who asks, in the groups that the tables name. Anna is an administrator, Ben is not. `persons` are people
   * and programs with all their rights; `accounts` are those with rights of their own. Code has no key and signs in
   * nowhere: it only calls capabilities.
   */
  const everybody = async (appId: AppId) => {
    const itself = await accountAt(appId, "cloud.app", appId);
    return {
      administrators: {
        "Anna in the browser": await session(anna),
        "a key with all rights of Anna": await keyOf(await allRightsOf(anna)),
        "a program that Anna connected": await programOf(anna, "read write admin"),
      },
      readOnly: { "a key of Anna that only reads": await keyOf(await allRightsOf(anna), ["read"]) },
      withoutRole: { "a program of Anna without the right to use Cloud": await programOf(anna, "openid profile") },
      people: {
        "Ben in the browser": await session(ben),
        "a key with all rights of Ben": await keyOf(await allRightsOf(ben)),
      },
      accounts: {
        "an account of Anna with rights of its own": await keyOf(await ownOf(anna)),
        "an account of an object": await keyOf(await accountAt("notebooks", "notebook", crypto.randomUUID())),
        "an account of the organization": await keyOf(await ofTheOrganization()),
        "the account with which the app signs in": await oauth({ service_account_id: itself }, itself, "read write admin"),
      },
    } satisfies Record<string, Record<string, Headers>>;
  };
  type Group = keyof Awaited<ReturnType<typeof everybody>>;
  type Row = Record<Group, number>;
  const personal = (answer: number, readOnly = answer): Row => ({
    administrators: answer,
    readOnly,
    withoutRole: 403,
    people: answer,
    accounts: 403,
  });
  const administration = (answer: number, readOnly = answer): Row => ({ ...personal(answer, readOnly), people: 403 });
  const everyAccount = (answer: number, readOnly = answer): Row => ({ ...personal(answer, readOnly), accounts: answer });

  const ID = "00000000-0000-4000-8000-000000000000";
  /** One of the six characters that Weather gives a saved place, for a place that does not exist. */
  const PLACE = "zz9990";
  const ULM = { name: "Ulm", lat: 48.4, lon: 9.99 };

  /** What each route answers to each group. Only one that asks for a person, or needs none on purpose, is here. */
  const TABLE: { app: AppId; route: string; body?: unknown; row: Row }[] = [
    { app: "dashboard", route: "GET /api/dashboard/settings", row: personal(200) },
    { app: "dashboard", route: "PUT /api/dashboard/settings", body: { shortcuts: [], board: null }, row: personal(200, 403) },
    { app: "dashboard", route: "GET /app/dashboard", row: personal(200) },
    { app: "tools", route: "GET /tools/api/webhooks/endpoints", row: personal(200) },
    { app: "tools", route: "POST /tools/api/webhooks/endpoints", body: { name: "Test" }, row: personal(201, 403) },
    { app: "tools", route: `DELETE /tools/api/webhooks/endpoints/${ID}`, row: personal(404, 403) },
    { app: "tools", route: `GET /tools/api/webhooks/endpoints/${ID}/logs`, row: personal(200) },
    { app: "tools", route: "GET /tools/api/webhooks/incoming-logs", row: personal(200) },
    { app: "tools", route: "GET /tools/api/webhooks/outgoing-logs", row: personal(200) },
    // The address is refused as one of this machine, so nothing is sent.
    {
      app: "tools",
      route: "POST /tools/api/webhooks/send",
      body: { url: "http://127.0.0.1/", method: "GET", headers: {} },
      row: personal(400, 403),
    },
    { app: "tools", route: "PUT /tools/api/admin/settings/other", body: { value: 1 }, row: administration(400, 403) },
    { app: "tools", route: "GET /tools/uuid", row: { ...everyAccount(200), withoutRole: 200 } },
    { app: "tools", route: "POST /tools/api/markdown/pdf", body: {}, row: everyAccount(400) },
    { app: "weather", route: "POST /api/weather/locations", body: ULM, row: personal(201, 403) },
    { app: "weather", route: `DELETE /api/weather/locations/${PLACE}`, row: personal(404, 403) },
    { app: "weather", route: `GET /app/weather/${PLACE}`, row: personal(404) },
    { app: "weather", route: "GET /api/weather", row: everyAccount(200) },
    { app: "weather", route: "GET /api/weather/current", row: everyAccount(200) },
    { app: "weather", route: "GET /api/weather/geo/search?q=Ulm", row: everyAccount(200) },
    { app: "weather", route: "PUT /api/weather/admin/settings", body: {}, row: administration(204, 403) },
    { app: "weather", route: "DELETE /api/weather/admin/settings/other", row: administration(400, 403) },
    { app: "weather", route: "GET /admin/weather", row: administration(200) },
    { app: "accounts", route: "GET /api/accounts/groups", row: personal(200) },
    { app: "accounts", route: `GET /app/accounts/groups/${ID}`, row: personal(404) },
    { app: "accounts", route: "GET /app/accounts/groups", row: personal(200) },
    { app: "accounts", route: "GET /app/accounts", row: { ...administration(200), people: 302 } },
    { app: "accounts", route: `GET /api/accounts/users/${ID}/avatar`, row: personal(404) },
    {
      app: "accounts",
      route: "POST /api/accounts/action-notice",
      body: { action: "group.create", name: "Garden" },
      row: personal(200, 403),
    },
  ];

  test("each route answers each sort of account as before", async () => {
    for (const app of new Set(TABLE.map((entry) => entry.app))) {
      const groups = Object.entries(await everybody(app)) as [Group, Record<string, Headers>][];
      for (const { route, body, row } of TABLE.filter((entry) => entry.app === app)) {
        const [method, path] = route.split(" ") as [string, string];
        for (const [group, callers] of groups)
          for (const [who, headers] of Object.entries(callers)) {
            const answer = await send(app, headers, method, path, body);
            expect({ route, who, status: answer.status }).toEqual({ route, who, status: row[group] });
          }
      }
    }
  }, 120_000);

  /** The routes of Accounts that do not belong to the administration. The table above holds those that ask for a person. */
  const NOT_ADMINISTRATION = new Set([
    "GET /api/accounts/groups",
    "GET /api/accounts/users/:id/avatar",
    "POST /api/accounts/action-notice",
    // Who manages a group is a question of its own, and has a test of its own below.
    "POST /api/accounts/groups/:id/members",
    "DELETE /api/accounts/groups/:id/members",
    "GET /app/accounts",
    "GET /app/accounts/groups",
    "GET /app/accounts/groups/:id",
    // Old addresses that only lead to the new one.
    "GET /app/accounts/duplicate-emails",
    "GET /app/accounts/api-keys",
    "GET /app/accounts/api-keys/*",
    "GET /app/accounts/service-accounts",
    "GET /app/accounts/service-accounts/*",
    "GET /app/accounts/agents",
  ]);

  test("every other route of Accounts and of the IPA hosts needs the role of an administrator, from the person and from the sign-in", async () => {
    for (const app of ["accounts", "ipa-hosts"] as const) {
      const { administrators, readOnly, ...others } = await everybody(app);
      const routes = new Map(
        clouds
          .get(app)!
          .routes.filter(({ method, path }) => method !== "ALL" && !NOT_ADMINISTRATION.has(`${method} ${path}`))
          .map(({ method, path }) => [`${method} ${path}`, { method, path }]),
      );
      expect(routes.size).toBeGreaterThan(app === "accounts" ? 50 : 15);
      for (const [route, { method, path }] of routes) {
        const ask = async (headers: Headers) =>
          (await send(app, headers, method, path.replace(/:\w+(?:\{[^}]+\})?/g, ID), method === "GET" ? undefined : {})).status;
        for (const [who, headers] of Object.values(others).flatMap((callers) => Object.entries(callers)))
          expect({ route, who, status: await ask(headers) }).toEqual({ route, who, status: 403 });
        const [browser, ...programs] = await Promise.all(Object.values(administrators).map(ask));
        expect({ route, opens: [200, 204, 302, 400, 404].includes(browser!), programs }).toEqual({
          route,
          opens: true,
          programs: [browser!, browser!],
        });
        // A sign-in that only reads opens what only reads. The preview of a message to many people reads, too.
        const reads = method === "GET" || route === "POST /api/accounts/notifications/batches/preview";
        for (const headers of Object.values(readOnly))
          expect({ route, readOnly: await ask(headers) }).toEqual({ route, readOnly: reads ? browser! : 403 });
      }
    }
  }, 120_000);

  test("whoever manages a group changes its members, also with a program that has all rights of this person", async () => {
    const group = async (name: string) =>
      insertAccount(sql`INSERT INTO auth.groups (cn, name, provider)
        VALUES (${`local:${name}`}, ${name}, 'local') RETURNING id`);
    const [managed, other] = [await group(`managed-${crypto.randomUUID()}`), await group(`other-${crypto.randomUUID()}`)];
    await sql`INSERT INTO auth.group_manager_users_v2 (group_id, user_id) VALUES (${managed}::uuid, ${ben}::uuid)`;
    const granted = await ofTheOrganization();
    await sql`INSERT INTO auth.group_manager_service_accounts (group_id, service_account_id) VALUES (${managed}::uuid, ${granted}::uuid)`;
    const ofAccounts = await everybody("accounts");
    const phone = { cookie: `${PWA_COOKIES.session}=${(await createTestAppSession(ben)).token}` };
    /** The answers for the group that Ben and one account of the organization manage, and for a group that only administrators manage. */
    const rows: [Record<string, Headers>, number, number][] = [
      [ofAccounts.administrators, 200, 200],
      [ofAccounts.readOnly, 403, 403],
      [ofAccounts.withoutRole, 403, 403],
      [ofAccounts.people, 200, 403],
      [{ "the phone of Ben": phone }, 200, 403],
      [ofAccounts.accounts, 403, 403],
      [{ "an account of the organization that manages the group": await keyOf(granted) }, 200, 403],
      [{ "the same account with a key that only reads": await keyOf(granted, ["read"]) }, 403, 403],
    ];
    for (const [callers, inManaged, inOther] of rows)
      for (const [who, headers] of Object.entries(callers))
        for (const [id, status] of [
          [managed, inManaged],
          [other, inOther],
        ] as const)
          for (const method of ["POST", "DELETE"]) {
            const answer = await send("accounts", headers, method, `/api/accounts/groups/${id}/members`, { type: "user", id: anna });
            expect({ who, method, managed: id === managed, status: answer.status }).toEqual({
              who,
              method,
              managed: id === managed,
              status,
            });
          }

    // An account manages a group by its own grant. This way never answers for a person, not even for an administrator.
    const user = await accounts.users.get({ id: anna });
    if (!user) throw new Error("Anna is missing");
    const asPerson = await accountsAppService.group.member.add({ actor: { kind: "user", user }, id: managed, userId: ben });
    expect(asPerson.ok || asPerson.error.status).toBe(403);
    await sql`DELETE FROM auth.groups WHERE id IN (${managed}::uuid, ${other}::uuid)`;
  }, 60_000);

  test("below /pwa/ only the phone of a person is signed in, never a key", async () => {
    const { token } = await createTestAppSession(anna);
    const phone = { cookie: `${PWA_COOKIES.session}=${token}` };
    for (const path of ["/pwa/", "/pwa/settings"]) {
      expect({ path, status: (await send("pwa", phone, "GET", path)).status }).toEqual({ path, status: 200 });
      for (const [who, headers] of Object.values(await everybody("pwa")).flatMap((callers) => Object.entries(callers))) {
        // A page leads to the launch of the app, anything else is not signed in.
        const { status } = await send("pwa", headers, "GET", path);
        expect({ path, who, signedOut: status === 302 || status === 401 }).toEqual({ path, who, signedOut: true });
      }
    }
  });

  const askCapability = async (
    http: ReturnType<typeof capabilityHttp>,
    headers: Headers,
    kind: "queries" | "actions",
    name: string,
    call: { input: unknown; target?: { type: string; id: string } },
  ) => {
    const answer = await http.request(`/api/capabilities/v1/${kind}/${name}`, {
      method: "POST",
      headers: {
        ...headers,
        "content-type": "application/json",
        ...(kind === "actions" ? { "idempotency-key": crypto.randomUUID() } : {}),
      },
      body: JSON.stringify(call),
    });
    const body = z
      .looseObject({ code: z.string().optional(), message: z.string().optional(), data: z.unknown().optional() })
      .parse(await answer.json());
    return { ...body, answer: answer.ok ? "ok" : `${answer.status} ${body.code}` };
  };
  /** Code calls a capability under its mandate. */
  const askAsCode = async (app: AppId, definitions: CapabilityDefinitions, kind: "query" | "action", localId: string, call: object) => {
    const { id } = await insertCodeAccount(`demo.item:${crypto.randomUUID()}`);
    const serviceAccount = await serviceAccounts.get({ id });
    if (!serviceAccount) throw new Error("The account is missing");
    const authority: RequestAuthority = {
      actor: {
        kind: "service_account",
        serviceAccount,
        delegatedUser: null,
        scopes: ["read", "write"],
        delegation: { kind: "invocation", callingAppId: "core", credentialKind: "mandate", invocationId: crypto.randomUUID() },
      },
      accessSubject: { type: "service_account", serviceAccountId: id },
      credentialKind: "invocation",
      scopes: ["read", "write"],
    };
    const compiled = compileCapabilities(app, definitions);
    const result = await invokeCompiledCapability({
      compiled,
      kind,
      localId,
      input: {},
      ...call,
      expectedSchemaHash: compiled[kind === "query" ? "queries" : "actions"].get(localId)?.manifest.schemaHash ?? null,
      context: {
        authority,
        actor: authority.actor,
        accessSubject: authority.accessSubject,
        user: null,
        locale: "en",
        requestId: "code",
        origin: "http",
        signal: new AbortController().signal,
        idempotencyKey: kind === "action" ? crypto.randomUUID() : undefined,
      },
    });
    return result.ok ? "ok" : `${result.error.status} ${result.error.code}`;
  };

  test("the capabilities of Weather give saved places to people and forecasts to every account", async () => {
    const http = capabilityHttp("weather", weatherCapabilities);
    const groups = await everybody("weather");
    const missing = { type: "weather.location", id: PLACE };
    const search = { query: "", tags: [], limit: 5 };
    // The answer to a person. Every account with rights of its own gets the same refusal, except where `everybody` stands.
    const calls = [
      { kind: "query", name: "location.search", call: { input: search }, person: "ok" },
      { kind: "query", name: "location.list", call: { input: {} }, person: "ok" },
      { kind: "query", name: "location.read", call: { input: { id: PLACE } }, person: "404 NOT_FOUND" },
      { kind: "query", name: "current", call: { input: {} }, person: "ok" },
      { kind: "query", name: "forecast.get", call: { input: { source: { kind: "saved", locationId: PLACE } } }, person: "404 NOT_FOUND" },
      {
        kind: "query",
        name: "forecast.current",
        call: { input: { source: { kind: "saved", locationId: PLACE } } },
        person: "404 NOT_FOUND",
      },
      {
        kind: "query",
        name: "forecast.current",
        call: { input: { source: { kind: "coordinates", lat: 48, lon: 9 } } },
        person: "ok",
        everybody: true,
      },
      {
        kind: "query",
        name: "forecast.get",
        call: { input: { source: { kind: "coordinates", lat: 48, lon: 9 } } },
        person: "ok",
        everybody: true,
      },
      { kind: "action", name: "location.create", call: { input: ULM }, person: "ok" },
      { kind: "action", name: "location.delete", call: { input: {}, target: missing }, person: "404 NOT_FOUND" },
    ] as const;
    expect(new Set(calls.map(({ name }) => name)).size).toBe(
      Object.keys(weatherCapabilities.queries).length + Object.keys(weatherCapabilities.actions).length,
    );
    for (const { kind, name, call, person: toPerson, ...rest } of calls) {
      const toAccount = "everybody" in rest ? toPerson : "400 ONLY_FOR_PEOPLE";
      const expected: Record<Group, string> = {
        administrators: toPerson,
        readOnly: kind === "query" ? toPerson : "403 FORBIDDEN",
        withoutRole: "403 FORBIDDEN",
        people: toPerson,
        accounts: toAccount,
      };
      for (const [group, callers] of Object.entries(groups) as [Group, Record<string, Headers>][])
        for (const [who, headers] of Object.entries(callers)) {
          const { answer } = await askCapability(http, headers, kind === "query" ? "queries" : "actions", `weather/${name}`, call);
          expect({ name, who, answer }).toEqual({ name, who, answer: expected[group] });
        }
      expect({ name, code: await askAsCode("weather", weatherCapabilities, kind, name, call) }).toEqual({ name, code: toAccount });
    }
  }, 60_000);

  test("a refusal says what is missing, in the language of the request", async () => {
    const headers = await keyOf(await ownOf(anna));
    const said = async (app: AppId, path: string, language: string) => {
      const answer = await send(app, { ...headers, "accept-language": language }, "GET", path);
      return { status: answer.status, message: (await answer.json()).message };
    };
    expect(await said("dashboard", "/api/dashboard/settings", "en")).toEqual({
      status: 403,
      message: "Dashboard settings belong to a person. Sign in as a person, or use an API key with all rights of a person.",
    });
    expect(await said("dashboard", "/api/dashboard/settings", "de")).toEqual({
      status: 403,
      message:
        "Die Einstellungen des Dashboards gehören einer Person. Melde dich als Person an oder benutze einen API-Schlüssel mit allen Rechten einer Person.",
    });
    expect((await said("tools", "/tools/api/webhooks/endpoints", "en")).message).toStartWith("Webhooks belong to a person. ");
    expect((await said("tools", "/tools/api/webhooks/endpoints", "de")).message).toStartWith("Webhooks gehören einer Person. ");
    const page = await send("tools", { ...headers, "accept-language": "en" }, "GET", "/tools/webhooks");
    expect(await page.text()).toContain("Webhooks belong to a person. ");
    const place = await send("weather", { ...headers, "accept-language": "de" }, "POST", "/api/weather/locations", ULM);
    expect((await place.json()).message).toStartWith("Gespeicherte Orte gehören einer Person. ");

    // The scope comes first: a key that only reads hears about its scope when it wants to change something. The key of a
    // person's own account has no scopes, so the account of the organization shows it.
    const reads = await keyOf(await ofTheOrganization(), ["read"]);
    const change = await send("weather", reads, "POST", "/api/weather/locations", ULM);
    expect({ status: change.status, message: (await change.json()).message }).toEqual({
      status: 403,
      message: expect.stringContaining("scope"),
    });
    const http = capabilityHttp("weather", weatherCapabilities);
    expect(await askCapability(http, reads, "actions", "weather/location.create", { input: ULM })).toMatchObject({
      answer: "403 FORBIDDEN",
      message: expect.stringContaining("scope"),
    });
    const list = await askCapability(http, reads, "queries", "weather/location.list", { input: {} });
    expect(list).toMatchObject({
      answer: "400 ONLY_FOR_PEOPLE",
      message: expect.stringMatching(/^Saved places belong to a person\. /),
    });
  });

  test("the browser and a program with all rights of Anna read and change the same things, and Ben sees none of them", async () => {
    const [browser, program, bens] = [await session(anna), await keyOf(await allRightsOf(anna)), await session(ben)];
    const read = async (app: AppId, headers: Headers, path: string) => {
      const answer = await send(app, headers, "GET", path);
      expect({ path, status: answer.status }).toEqual({ path, status: 200 });
      return answer.text();
    };
    const pairs = [
      [browser, program, "From the browser"],
      [program, browser, "From the program"],
    ] as const;
    for (const [writes, reads, name] of pairs) {
      const shortcut = { id: "docs", kind: "link", href: "/docs", title: name, icon: "ti ti-book" };
      expect((await send("dashboard", writes, "PUT", "/api/dashboard/settings", { shortcuts: [shortcut], board: null })).status).toBe(200);
      expect(await read("dashboard", reads, "/api/dashboard/settings")).toContain(name);
      expect(await read("dashboard", reads, "/app/dashboard")).toContain(name);
      expect(await read("dashboard", bens, "/api/dashboard/settings")).not.toContain(name);

      const endpoint = await send("tools", writes, "POST", "/tools/api/webhooks/endpoints", { name });
      const endpointPath = `/tools/api/webhooks/endpoints/${(await endpoint.json()).id}`;
      expect(await read("tools", reads, "/tools/api/webhooks/endpoints")).toContain(name);
      expect(await read("tools", reads, "/tools/webhooks")).toContain(name);
      expect(await read("tools", bens, "/tools/api/webhooks/endpoints")).not.toContain(name);
      expect((await send("tools", bens, "DELETE", endpointPath)).status).toBe(404);
      expect((await send("tools", reads, "DELETE", endpointPath)).status).toBe(204);

      const place = await (await send("weather", writes, "POST", "/api/weather/locations", { ...ULM, name })).json();
      expect(await read("weather", reads, `/app/weather/${place.id}`)).toContain(name);
      expect((await send("weather", bens, "GET", `/app/weather/${place.id}`)).status).toBe(404);
      expect((await send("weather", bens, "DELETE", `/api/weather/locations/${place.id}`)).status).toBe(404);
      expect((await send("weather", reads, "DELETE", `/api/weather/locations/${place.id}`)).status).toBe(200);
    }
  }, 60_000);

  test("the audit log names the account that acted and the person whose rights applied", async () => {
    const http = capabilityHttp("weather", weatherCapabilities);
    const [laptop, backup] = [await allRightsOf(anna), await ownOf(anna)];
    const save = async (accountId: string, name: string) =>
      (await askCapability(http, await keyOf(accountId), "actions", "weather/location.create", { input: { ...ULM, name } })).answer;
    const entry = async (label: string) => {
      const [event] = (await audit.list({ filter: { action: "weather.capability.location.create", target: label } })).items;
      if (!event) throw new Error("The entry is missing");
      return { outcome: event.outcome, userId: event.actor.userId, account: event.actor.account };
    };
    expect(await save(laptop, "Saved by the laptop")).toBe("ok");
    expect(await entry("Saved by the laptop")).toEqual({
      outcome: "allowed",
      userId: anna,
      account: { kind: "service_account", id: laptop },
    });
    expect(await save(backup, "Refused to the backup")).toBe("400 ONLY_FOR_PEOPLE");
    // The person here is the owner of the account, not somebody whose rights applied: the entry says that it was refused.
    expect(await entry("Refused to the backup")).toEqual({
      outcome: "denied",
      userId: anna,
      account: { kind: "service_account", id: backup },
    });
  });

  test("the search in Accounts finds what the role and the directory allow", async () => {
    const tag = crypto.randomUUID().slice(0, 8);
    const carla = await insertAccount(sql`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`carla-${tag}`}, 'local', 'user', ${`Carla ${tag}`}) RETURNING id`);
    const garden = await insertAccount(sql`INSERT INTO auth.groups (cn, name, provider)
      VALUES (${`garden-${tag}`}, ${`Garden ${tag}`}, 'local') RETURNING id`);
    const ofOrganization = await ofTheOrganization(`Import ${tag}`);
    const ofObject = await accountAt("notebooks", "notebook", tag);
    await allRightsOf(anna, `Laptop of Anna ${tag}`);
    await allRightsOf(ben, `Laptop of Ben ${tag}`);
    const annas = await ownOf(anna, `Backup of Anna ${tag}`);
    await ownOf(ben, `Backup of Ben ${tag}`);
    // Its stored name and its title hold the searched text, and still nobody finds it: it has no record to open.
    const code = await insertCodeAccount(`demo.item:${tag}`, { title: `Code ${tag}` });

    const found = z.array(z.object({ ref: z.object({ id: z.string() }), links: z.array(z.object({ href: z.string() })) }));
    const http = capabilityHttp("accounts", accountsCapabilities);
    const input = { query: tag, tags: [], limit: 20 };
    const search = async (headers: Headers, query = tag) => {
      const { answer, data } = await askCapability(http, headers, "queries", "accounts/search", { input: { ...input, query } });
      return answer === "ok" ? Object.fromEntries(found.parse(data).map(({ ref, links }) => [ref.id, links[0]?.href])) : answer;
    };
    const administrator = {
      [carla]: `/app/accounts/users/${carla}`,
      [garden]: `/app/accounts/groups/${garden}`,
      [ofOrganization]: `/app/accounts/users/${ofOrganization}`,
      [ofObject]: `/app/accounts/users/${ofObject}`,
      [annas]: "/me/service-accounts",
    };
    const expected: Record<Group, Awaited<ReturnType<typeof search>>> = {
      administrators: administrator,
      readOnly: administrator,
      withoutRole: "403 FORBIDDEN",
      people: { [garden]: `/app/accounts/groups/${garden}` },
      accounts: "400 ONLY_FOR_PEOPLE",
    };
    for (const [group, callers] of Object.entries(await everybody("accounts")) as [Group, Record<string, Headers>][])
      for (const [who, headers] of Object.entries(callers))
        expect({ who, found: await search(headers) }).toEqual({ who, found: expected[group] });
    // Every page of Accounts that the search leads to opens; the page for own accounts belongs to Core.
    for (const href of Object.values(administrator).filter((link) => link.startsWith("/app/accounts/")))
      expect({ href, status: (await send("accounts", await session(anna), "GET", href)).status }).toEqual({ href, status: 200 });
    const handle = `code-${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
    await sql`UPDATE auth.service_accounts SET handle = ${handle} WHERE id = ${code.id}::uuid`;
    for (const [who, headers] of Object.entries((await everybody("accounts")).administrators))
      expect({ who, found: await search(headers, handle) }).toEqual({ who, found: {} });
    expect(await askAsCode("accounts", accountsCapabilities, "query", "search", { input })).toBe("400 ONLY_FOR_PEOPLE");

    // The phone of an administrator signs in without this role, so it finds what somebody without it finds.
    const { token } = await createTestAppSession(anna);
    let authority: RequestAuthority | undefined;
    await new Hono<AuthContext>()
      .get("/pwa/probe", auth.requireRole("*"), (c) => {
        authority = auth.getAuthority(c);
        return c.body(null, 204);
      })
      .request("/pwa/probe", { headers: { cookie: `${PWA_COOKIES.session}=${token}` } });
    if (!authority) throw new Error("Nobody signed in");
    const onPhone = await searchAccounts({ query: tag, tags: [], limit: 20 }, { authority, locale: "en" }, accountsAppService.entity.list);
    expect(onPhone.ok && onPhone.data.data.map(({ ref }) => ref.id)).toEqual([garden]);
    // The number of hits tells nobody that Ben has an account: the directory counts only what it shows.
    const { items, total } = await accountsAppService.entity.list({
      actor: { userId: anna, uid: "anna", roles: ["user", "admin"], provider: "local" },
      search: `Backup of Ben ${tag}`,
      kinds: ["service_account"],
    });
    expect({ items, total }).toEqual({ items: [], total: 0 });
    await sql`DELETE FROM auth.users WHERE id = ${carla}::uuid`;
    await sql`DELETE FROM auth.groups WHERE id = ${garden}::uuid`;
  });
});
