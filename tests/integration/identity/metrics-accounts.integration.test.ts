import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { busyOnLockConflict, resourceEnded, sql, takeOverServiceAccounts } from "@k2b/cloud";
import { type AuthContext, auth, type RequestAuthority, requestCaller } from "@k2b/cloud/server";
import { serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { Hono } from "hono";
import { SignJWT } from "jose";
import { createObjectServiceAccountRoutes, objectServiceAccountsPath } from "../../../packages/cloud/src/api/object-service-accounts";
import * as connectionState from "../../../packages/cloud/src/runtime/connections";
import { withRequestSql } from "../../../packages/cloud/src/runtime/request-sql";
import { requireAppAccess } from "../../../packages/cloud/src/server/middleware/app-access";
import { prepareIdentitySigner } from "../../../packages/cloud/src/services/identity/key-ring";
import { getIdentityRuntimeConfig } from "../../../packages/cloud/src/services/identity/runtime-config";
import { createTestSession } from "../../../packages/cloud/src/services/session/session.test-fixture";
import { useTestSettings } from "../../../packages/cloud/src/services/settings/settings.test-fixture";
import { registerSsrTestPlugin } from "../../../packages/ui/test/ssr-test-plugin";
import { uniqueCallerAddress } from "../../../scripts/fixtures/caller-address";
import { insertCodeAccount } from "../../../scripts/fixtures/code-account";
import { asCore } from "../../../scripts/fixtures/platform";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

// Who reads the metrics, who manages their accounts, and what becomes of the tokens from before. The database, the
// sign-ins and the middleware are real, only the numbers of the metrics are made up.
if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("metrics_accounts");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");
const root = mkdtempSync(join(tmpdir(), "metrics-accounts-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { denied } = await import("../../../apps/cloud/services/gateway-ops/src/app-status");
const { gatewayOpsCapabilities } = await import("../../../apps/cloud/services/gateway-ops/src/capabilities");
const { app } = await import("../../../apps/cloud/services/gateway-ops/src/config");
const { router } = await import("../../../apps/cloud/services/gateway-ops/src/router");
const service = await import("../../../apps/cloud/services/gateway-ops/src/observability/metrics/service");
const { canReadMetrics, METRICS_REF, metricsAccountsBefore, metricsServiceAccounts } = await import(
  "../../../apps/cloud/services/gateway-ops/src/observability/metrics/accounts"
);

type Headers = Record<string, string>;
const PAST = "2001-02-03T04:05:00Z";
const ORIGIN = "http://cloud.test";

suiteFor(
  "database",
  "valkey",
  "nats",
)("the service accounts of the metrics", () => {
  // Every test asks many routes as the same few accounts, and the limit counts them by account.
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  const accountsPath = `${objectServiceAccountsPath(app.meta)}/metrics`;
  const own = connectionState.connections;
  const spies: { mockRestore: () => void }[] = [];
  const cloud = new Hono<AuthContext>();
  let anna: string;
  let ben: string;

  beforeAll(async () => {
    spies.push(
      spyOn(connectionState, "connections").mockImplementation(() => ({ ...own(), appId: "gateway-ops" })),
      spyOn(service, "getMetricsSnapshot").mockResolvedValue({
        generatedAt: PAST,
        expiresAt: 0,
        text: "cloud_up 1\n",
        series: 1,
        collectors: [],
      }),
    );
    // As Cloud starts the application: its entry, then the routes for service accounts, then its own. Without the
    // middleware that only prepares pages.
    cloud.use(
      "*",
      requireAppAccess(app.meta, async (c) => c.json({ message: "No entry" }, 403)),
    );
    cloud.route(objectServiceAccountsPath(app.meta), createObjectServiceAccountRoutes(app.meta.id, gatewayOpsCapabilities)!);
    for (const { method, path, handler } of router.routes)
      if (method !== "ALL" || path.startsWith("/api/")) cloud.on(method, path, handler);
    [anna, ben] = [await person("Anna Muster", true), await person("Ben Beispiel", false)];
  });
  afterAll(async () => {
    for (const spy of spies) spy.mockRestore();
    await sql`DELETE FROM auth.users WHERE id IN (${anna}::uuid, ${ben}::uuid)`;
  });

  const person = async (name: string, admin: boolean) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${`metrics-${crypto.randomUUID()}`}, 'local', 'user', ${name}, ${admin}) RETURNING id`;
    return row!.id;
  };
  const send = (headers: Headers, method: string, path: string, body?: unknown) => {
    const request = new Request(`${ORIGIN}${path}`, {
      method,
      headers: {
        ...headers,
        "x-forwarded-for": uniqueCallerAddress(),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return withRequestSql(request, async () => cloud.fetch(request));
  };
  const status = async (headers: Headers, path = "/metrics") => (await send(headers, "GET", path)).status;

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
  const clientOf = (accountId: string, scope: string) => oauth({ service_account_id: accountId }, accountId, scope);
  /** The same limit as every key that somebody creates today: none. */
  const keyOf = async (accountId: string, scopes: string[] | null = null): Promise<Headers> => {
    const key = await asCore(() => serviceAccountCredentials.createApiToken({ serviceAccountId: accountId, name: "Key", scopes }));
    if (!key.ok) throw new Error(key.error.message);
    return { authorization: `Bearer ${key.data.token}` };
  };
  const personalKey = async (userId: string) => {
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, delegated_user_id)
      VALUES ('Laptop', 'user_delegated', ${userId}::uuid) RETURNING id`;
    return keyOf(account!.id);
  };
  const ownAccount = async (userId: string) => {
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, owned_by_user_id, account_access)
      VALUES ('Backup', ${userId}::uuid, 'own') RETURNING id`;
    return keyOf(account!.id);
  };
  const accountAt = async (appId: string, type: string, id: string) => {
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
      VALUES (${`At ${appId}.${type}`}, 'resource_bound', ${appId}, ${type}, ${id}) RETURNING id`;
    return account!.id;
  };
  const organizationAccount = async () => {
    const account = await serviceAccounts.createStandalone({ name: `Import ${crypto.randomUUID()}` });
    if (!account.ok) throw new Error(account.error.message);
    return account.data.id;
  };

  type Account = { id: string; name: string; level: string | null; status: string; key: { id: string; state: string } | null };
  const list = async (): Promise<Account[]> => {
    const answer = await send(await session(anna), "GET", `${accountsPath}/cloud?per_page=100`);
    expect(answer.status).toBe(200);
    return (await answer.json()).items;
  };
  const create = async (name: string): Promise<{ account: Account; key: Headers }> => {
    const answer = await send(await session(anna), "POST", `${accountsPath}/cloud`, { name, level: "read", key: { expiresAt: null } });
    const made = await answer.json();
    expect({ status: answer.status, made }).toMatchObject({ status: 201, made: { account: { name, level: "read" } } });
    return { account: made.account, key: { authorization: `Bearer ${made.key.token}` } };
  };
  /** What the middleware makes of a sign-in, for what does not stand behind a route of its own. */
  const authorityOf = async (headers: Headers): Promise<RequestAuthority> => {
    let authority: RequestAuthority | undefined;
    const probe = new Hono<AuthContext>().use(auth.requireRole("*")).get("/", (c) => {
      authority = auth.getAuthority(c);
      return c.body(null, 204);
    });
    await probe.request("/", { headers });
    if (!authority) throw new Error("Nobody signed in");
    return authority;
  };
  const takeOver = () => takeOverServiceAccounts(gatewayOpsCapabilities, "metrics", metricsAccountsBefore);

  test("an administrator gives a monitoring system an account, and its key reads the metrics and nothing else is needed", async () => {
    const { account, key } = await create("Prometheus");
    const answer = await send(key, "GET", "/metrics");
    expect({ status: answer.status, text: await answer.text() }).toEqual({ status: 200, text: "cloud_up 1\n" });
    const [access] = await sql<
      { count: number }[]
    >`SELECT count(*)::int AS count FROM auth.access WHERE service_account_id = ${account.id}::uuid`;
    expect(access!.count).toBe(0);
    await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${account.id}::uuid`;
    expect(await status(key)).toBe(401);
  });

  test("only an administrator who signed in, and the key of an account of the metrics, read them", async () => {
    const { account, key } = await create("Grafana");
    const annasSession = await session(anna);
    // A program with `read` reads what its administrator reads, as everywhere in the administration.
    const allowed = {
      annasSession,
      annasProgram: await programOf(anna, "read"),
      annasFullProgram: await programOf(anna, "read write admin"),
      key,
    };
    const refused = {
      annasProgramWithoutRead: await programOf(anna, "openid profile"),
      annasPersonalKey: await personalKey(anna),
      annasOwnAccount: await ownAccount(anna),
      bensSession: await session(ben),
      bensPersonalKey: await personalKey(ben),
      organization: await keyOf(await organizationAccount()),
      sameIdOfAnotherType: await keyOf(await accountAt("gateway-ops", "other", "cloud")),
      sameIdOfAnotherApp: await keyOf(await accountAt("shelves", "metrics", "cloud")),
      otherSpellingOfTheId: await keyOf(await accountAt("gateway-ops", "metrics", "CLOUD")),
      metricsThroughOAuth: await clientOf(account.id, "read write admin"),
    };
    for (const [who, headers] of Object.entries(allowed)) expect({ who, status: await status(headers) }).toEqual({ who, status: 200 });
    for (const [who, headers] of Object.entries(refused)) {
      const answer = await send(headers, "GET", "/metrics");
      expect({ who, status: answer.status, text: await answer.text() }).toEqual({ who, status: 403, text: "Insufficient permissions\n" });
    }
    const nobody = await send({}, "GET", "/metrics");
    expect({ status: nobody.status, text: await nobody.text() }).toEqual({ status: 401, text: "Authentication required\n" });
  });

  test("the accounts of a Code and of an application itself do not read the metrics", async () => {
    const key = await authorityOf((await create("Alerting")).key);
    if (key.actor.kind !== "service_account") throw new Error("An API key signs in as its account");
    expect(canReadMetrics(key)).toBe(true);
    const code = await insertCodeAccount("gateway-ops.metrics:cloud");
    const itself = await accountAt("gateway-ops", "cloud.app", "gateway-ops");
    for (const id of [code.id, itself]) {
      const serviceAccount = await serviceAccounts.get({ id });
      if (!serviceAccount) throw new Error("The account is missing");
      // Exactly the sign-in that is allowed, only with another account.
      expect(canReadMetrics({ ...key, actor: { ...key.actor, serviceAccount } })).toBe(false);
    }
    // An application signs in with OAuth. It finds nothing here either, whatever it asks for.
    const headers = await clientOf(itself, "read write admin");
    for (const path of ["/metrics", "/api/notifications", "/api/notifications/summary", "/api/logging", `${accountsPath}/cloud`])
      expect({ path, status: await status(headers, path) }).toEqual({ path, status: 403 });
  });

  test("an account of the metrics reaches no other route of this application", async () => {
    const { account, key } = await create("Only metrics");
    const id = crypto.randomUUID();
    const routes = new Map(
      cloud.routes.filter(({ method }) => method !== "ALL").map(({ method, path }) => [`${method} ${path}`, { method, path }]),
    );
    expect(routes.size).toBeGreaterThan(80);
    const reached: string[] = [];
    for (const [route, { method, path }] of routes) {
      const address = path
        .replace(/:objectId/g, "cloud")
        .replace(/:accountId/g, account.id)
        .replace(/:\w+(?:\{[^}]+\})?/g, id)
        .replace("*", "other");
      const answer = await send(key, method, address, method === "GET" ? undefined : {});
      if (answer.status !== 403) reached.push(`${route}: ${answer.status}`);
    }
    expect(reached).toEqual(["GET /metrics: 200"]);
  }, 120_000);

  test("status, logs and notifications follow the person whose rights apply", async () => {
    const { key } = await create("Not a person");
    const callers = {
      annasSession: [await session(anna), true, true],
      annasPersonalKey: [await personalKey(anna), true, true],
      annasProgram: [await programOf(anna, "read write admin"), true, true],
      bensSession: [await session(ben), false, true],
      bensPersonalKey: [await personalKey(ben), false, true],
      annasOwnAccount: [await ownAccount(anna), false, false],
      organization: [await keyOf(await organizationAccount()), false, false],
      metrics: [key, false, false],
    } as const;
    for (const [who, [headers, administers, isPerson]] of Object.entries(callers)) {
      const authority = await authorityOf(headers);
      const { person: user } = requestCaller(authority);
      const context = {
        authority,
        actor: authority.actor,
        accessSubject: authority.accessSubject,
        user,
        locale: "en",
        requestId: "status",
        origin: "http" as const,
        signal: new AbortController().signal,
      };
      expect({
        who,
        status: denied(context) === null,
        logs: await status(headers, "/api/logging"),
        widget: await status(headers, "/api/logging/widget/errors"),
        gateway: await status(headers, "/api/gateway/metrics/snapshot"),
        notifications: await status(headers, "/api/notifications"),
      }).toEqual({
        who,
        status: administers,
        logs: administers ? 200 : 403,
        widget: administers ? 200 : 403,
        gateway: administers ? 200 : 403,
        notifications: isPerson ? 200 : 403,
      });
    }
  });

  test("a person sees the same notifications in the browser and in a program with all their rights, an account of its own none", async () => {
    const add = async (sender: string, subject: string) => {
      const [row] = await sql<{ id: string }[]>`INSERT INTO notifications.messages (recipient, subject, content, sent_by)
        VALUES ('reader@example.test', ${subject}, 'Hello', ${sender}::uuid) RETURNING id`;
      return row!.id;
    };
    const [bens, annas] = [await add(ben, "From Ben"), await add(anna, "From Anna")];
    const [browser, program, itsOwn] = [await session(ben), await personalKey(ben), await ownAccount(ben)];
    const read = async (headers: Headers, path: string) => {
      const answer = await send(headers, "GET", `/api/notifications${path}`);
      return { status: answer.status, body: await answer.json() };
    };
    for (const path of ["", "/summary", `/${bens}`]) {
      const seen = await read(browser, path);
      expect(seen.status).toBe(200);
      expect(await read(program, path)).toEqual(seen);
      expect((await read(itsOwn, path)).status).toBe(403);
    }
    expect((await read(browser, "")).body.notifications.map((entry: { subject: string }) => entry.subject)).toEqual(["From Ben"]);
    for (const headers of [browser, program, itsOwn]) expect((await read(headers, `/${annas}`)).status).toBe(403);
  });

  test("one key ends and the others go on", async () => {
    const [first, second, third] = [await create("First"), await create("Second"), await create("Third")];
    const headers = await session(anna);
    expect((await send(headers, "DELETE", `${accountsPath}/cloud/${second.account.id}`)).status).toBe(200);
    const replaced = await send(headers, "POST", `${accountsPath}/cloud/${third.account.id}/key/${third.account.key!.id}/replace`, {});
    expect(replaced.status).toBe(201);
    expect([await status(first.key), await status(second.key), await status(third.key)]).toEqual([200, 401, 401]);
    expect(await status({ authorization: `Bearer ${(await replaced.json()).key.token}` })).toBe(200);
  });

  test("only administrators manage the accounts, with a sign-in that may administer", async () => {
    const { account, key } = await create("Managed");
    const path = `${accountsPath}/cloud`;
    for (const [who, headers] of Object.entries({
      ben: await session(ben),
      bensKey: await personalKey(ben),
      annasOwnAccount: await ownAccount(anna),
      annasProgramWithoutAdmin: await programOf(anna, "read write"),
      itself: key,
    }))
      for (const [method, address, body] of [
        ["GET", path, undefined],
        ["POST", path, { name: "Mine", level: "read", key: null }],
        ["PATCH", `${path}/${account.id}`, { name: "Mine" }],
        ["DELETE", `${path}/${account.id}`, undefined],
      ] as const)
        expect({ who, method, status: (await send(headers, method, address, body)).status }).toEqual({ who, method, status: 403 });
    expect((await list()).find(({ id }) => id === account.id)).toMatchObject({ name: "Managed", key: { state: "active" } });
    // A program with all rights of an administrator manages them too, but no key makes another key.
    expect((await send(await personalKey(anna), "PATCH", `${path}/${account.id}`, { name: "Renamed" })).status).toBe(200);
    expect((await send(await personalKey(anna), "DELETE", `${path}/${account.id}`)).status).toBe(403);
    // The metrics have one ID, in exactly this spelling, and one level.
    const headers = await session(anna);
    for (const id of ["CLOUD", "other"]) expect((await send(headers, "GET", `${accountsPath}/${id}`)).status).toBe(404);
    expect((await send(headers, "POST", path, { name: "Writer", level: "write", key: null })).status).toBe(400);
  });

  test("an administrator who loses the role manages nothing any more, also in the middle of a request", async () => {
    const carla = await person("Carla Chef", true);
    try {
      const headers = await session(carla);
      const made = await send(headers, "POST", `${accountsPath}/cloud`, { name: "By Carla", level: "read", key: { expiresAt: null } });
      expect(made.status).toBe(201);
      const { key } = await made.json();
      const before = await authorityOf(headers);
      const level = (authority: RequestAuthority) =>
        sql.begin(async (tx) => {
          const found = await metricsServiceAccounts.authorize(tx, { id: METRICS_REF.id, ref: METRICS_REF }, { authority });
          return found.ok && found.data?.level;
        });
      expect(await level(before)).toBe("admin");
      // The Cloud app on a phone administers nothing, whoever signed in there.
      if (before.actor.kind !== "user") throw new Error("A session signs in as its person");
      expect(await level({ ...before, actor: { ...before.actor, sessionKind: "app" } })).toBe("none");
      await sql`UPDATE auth.users SET admin = false WHERE id = ${carla}::uuid`;
      // The request was let in as an administrator, and the role ends before it changes anything.
      expect(await level(before)).toBe("none");
      expect([await status(headers), await status(headers, `${accountsPath}/cloud`)]).toEqual([403, 403]);
      // The account belongs to the metrics and not to Carla.
      expect(await status({ authorization: `Bearer ${key.token}` })).toBe(200);
    } finally {
      await sql`DELETE FROM auth.users WHERE id = ${carla}::uuid`;
    }
  });

  test("the routes for tokens are gone and name the command that took their place", async () => {
    const headers = await session(anna);
    for (const [method, path] of [
      ["GET", "/api/gateway/metrics/tokens"],
      ["POST", "/api/gateway/metrics/tokens"],
      ["DELETE", `/api/gateway/metrics/tokens/${crypto.randomUUID()}`],
    ] as const)
      for (const [language, words] of [
        ["en", "run “cld plugins install service-accounts” and then “cld service-accounts ls gateway-ops.metrics cloud”"],
        ["de", "mit „cld plugins install service-accounts“ und danach „cld service-accounts ls gateway-ops.metrics cloud“"],
      ] as const) {
        const answer = await send(
          { ...headers, "accept-language": language },
          method,
          path,
          method === "POST" ? { name: "Old" } : undefined,
        );
        const { message } = await answer.json();
        expect({ method, status: answer.status, message }).toEqual({ method, status: 410, message: expect.stringContaining(words) });
      }
    expect((await send(await session(ben), "GET", "/api/gateway/metrics/tokens")).status).toBe(403);
  });

  test("each token that could read the metrics goes on with an account of its own, and every other one ends", async () => {
    const [shared] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
      VALUES ('Cloud metrics scrape', 'resource_bound', 'gateway-ops', 'metrics', 'cloud') RETURNING id`;
    const token = async (name: string, scopes: string[]) => {
      const made = await serviceAccountCredentials.createApiToken({ serviceAccountId: shared!.id, name, scopes });
      if (!made.ok) throw new Error(made.error.message);
      return { id: made.data.credential.id, headers: { authorization: `Bearer ${made.data.token}` } };
    };
    const tokens = {
      Prometheus: await token("Old Prometheus", ["metrics:read"]),
      Pulse: await token("Old Pulse", ["metrics:read", "read"]),
      ended: await token("Ended", ["metrics:read"]),
      read: await token("Only read", ["read"]),
      everything: await token("Everything else", ["read", "write", "admin", "gateway-ops:read"]),
      other: await token("Another scope", ["metrics:write"]),
      none: await token("No scope", []),
    };
    await sql`UPDATE auth.service_account_credentials SET expires_at = ${PAST}::timestamptz WHERE id = ${tokens.ended.id}::uuid`;
    // Core lets the accounts of an object wait until their application takes them over.
    await sql`UPDATE auth.service_accounts SET status = 'waiting', awaits_app = true WHERE id = ${shared!.id}::uuid`;
    for (const { headers } of Object.values(tokens)) expect(await status(headers)).toBe(401);

    // Two containers start at once.
    await Promise.all([takeOver(), takeOver()]);
    const opened = async () =>
      Object.fromEntries(
        await Promise.all(Object.entries(tokens).map(async ([name, { headers }]) => [name, await status(headers)] as const)),
      );
    const after = { Prometheus: 200, Pulse: 200, ended: 401, read: 401, everything: 401, other: 401, none: 401 };
    expect(await opened()).toEqual(after);

    const stored = async () => {
      const rows = await sql<{ id: string; name: string; account: string; status: string; owner: string }[]>`
        SELECT key.id, account.name, account.id AS account, account.status, account.owned_by_type || '/' || account.owned_by_id AS owner
        FROM auth.service_account_credentials key JOIN auth.service_accounts account ON account.id = key.service_account_id
        WHERE key.id IN ${sql(Object.values(tokens).map(({ id }) => id))} AND key.status = 'active'
          AND (key.expires_at IS NULL OR key.expires_at > now()) ORDER BY account.name`;
      return rows.map((row) => ({ ...row }));
    };
    const taken = await stored();
    expect(taken.map(({ name, status: state, owner }) => [name, state, owner])).toEqual([
      ["Old Prometheus", "active", "gateway-ops.metrics/cloud"],
      ["Old Pulse", "active", "gateway-ops.metrics/cloud"],
    ]);
    expect(new Set(taken.map(({ account }) => account)).size).toBe(2);
    // Whoever looks for a token that ended finds it in the audit log, with the reason.
    const ended = await sql<{ id: string }[]>`SELECT target_id AS id FROM audit.events
      WHERE action = 'service_account_credential.revoke' AND metadata->>'why' = 'Its scopes did not open the object'`;
    expect(ended.map(({ id }) => id).sort()).toEqual(
      [tokens.read, tokens.everything, tokens.other, tokens.none].map(({ id }) => id).sort(),
    );

    // Every further start finds nothing to do, and one account ends without the other.
    await takeOver();
    expect(await stored()).toEqual(taken);
    const shown = (await list()).filter(({ name }) => name.startsWith("Old "));
    expect(shown.map(({ name, level, key }) => [name, level, key?.state]).sort()).toEqual([
      ["Old Prometheus", "read", "active"],
      ["Old Pulse", "read", "active"],
    ]);
    const pulse = shown.find(({ name }) => name === "Old Pulse")!;
    expect((await send(await session(anna), "DELETE", `${accountsPath}/cloud/${pulse.id}`)).status).toBe(200);
    expect(await opened()).toEqual({ ...after, Pulse: 401 });
  }, 60_000);

  // The last test: nobody can add an account to the metrics after it.
  test("if the metrics ended, every account of them would end, and nobody could add one", async () => {
    const { key } = await create("Last one");
    expect(await status(key)).toBe(200);
    await busyOnLockConflict(() => sql.begin((tx) => resourceEnded(tx, METRICS_REF)));
    expect(await status(key)).toBe(401);
    // Only the account of a Code still stands in the list, and it does nothing any more.
    expect((await list()).filter((account) => account.status === "active")).toEqual([]);
    const late = await send(await session(anna), "POST", `${accountsPath}/cloud`, { name: "Too late", level: "read", key: null });
    expect(late.ok).toBe(false);
  });
});
