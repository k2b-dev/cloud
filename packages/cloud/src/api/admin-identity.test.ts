import { describe, expect, test } from "bun:test";
import { fail, ok } from "@k2b/stdlib";
import type { MiddlewareHandler } from "hono";
import { generateSpecs } from "hono-openapi";
import type { AuthContext } from "../server";
import { createAdminIdentityRoutes } from "./admin-identity";

const pass: MiddlewareHandler<AuthContext> = async (_c, next) => next();
const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const SERVICE_ACCOUNT_ID = "22222222-2222-4222-8222-222222222222";
const CREDENTIAL_ID = "33333333-3333-4333-8333-333333333333";
const admin = { id: ADMIN_ID, roles: ["admin"] } as AuthContext["Variables"]["user"];
const authenticateAdmin: MiddlewareHandler<AuthContext> = async (c, next) => {
  c.set("user", admin);
  await next();
};

type Dependencies = NonNullable<Parameters<typeof createAdminIdentityRoutes>[1]>;
const STANDALONE_ID = "44444444-4444-4444-8444-444444444444";
type StandaloneAccount = Awaited<ReturnType<Dependencies["serviceAccounts"]["listStandalone"]>>["items"][number];
const standaloneAccount = (overrides: Partial<StandaloneAccount> = {}): StandaloneAccount => ({
  id: STANDALONE_ID,
  name: "Release agent",
  kind: "agent",
  status: "active",
  delegatedUserId: null,
  appId: null,
  resourceType: null,
  resourceId: null,
  createdBy: ADMIN_ID,
  createdAt: "2026-09-02T00:00:00.000Z",
  ...overrides,
});

const dependencies = (overrides: Partial<Dependencies> = {}): Dependencies => ({
  apps: async () => [{ id: "inventory", name: "Inventory" }],
  status: async () => [],
  rewrap: async () => 0,
  revoke: async () => false,
  serviceAccounts: {
    getByResource: async ({ appId, resourceType, resourceId }) => ({
      ...standaloneAccount(),
      id: SERVICE_ACCOUNT_ID,
      kind: "resource_bound",
      appId,
      resourceType,
      resourceId,
    }),
    getOrCreateResourceBound: async ({ name, appId, resourceType, resourceId, createdBy }) =>
      ok({
        id: SERVICE_ACCOUNT_ID,
        name,
        kind: "resource_bound",
        status: "active",
        delegatedUserId: null,
        appId,
        resourceType,
        resourceId,
        createdBy: createdBy ?? null,
        createdAt: "2026-09-02T00:00:00.000Z",
      }),
    createStandalone: async ({ name, kind, createdBy }) => ok(standaloneAccount({ name, kind, createdBy: createdBy ?? null })),
    listStandalone: async () => ({ items: [standaloneAccount()], page: 1, perPage: 100, total: 1, hasNext: false }),
    get: async ({ id }) => (id === STANDALONE_ID ? standaloneAccount() : null),
    setStatus: async ({ status }) => ok(status),
    isFromBeforeChangeover: async () => false,
  },
  credentials: {
    createStandaloneApiToken: async ({ serviceAccountId, name, scopes, expiresAt, actor, access }) =>
      ok({
        credential: {
          id: CREDENTIAL_ID,
          serviceAccountId,
          name,
          kind: "api_token",
          status: "active",
          tokenPrefix: "cld_standalone_preview",
          scopes: access === "models" ? ["ai:inference"] : (scopes ?? []),
          expiresAt: expiresAt ?? null,
          lastUsedAt: null,
          createdBy: actor.id,
          createdAt: "2026-09-02T00:00:00.000Z",
          revokedAt: null,
          revokedBy: null,
        },
        token: "cld_standalone_preview.only-once-secret",
      }),
    createResourceApiToken: async ({ serviceAccountId, name, scopes, expiresAt, actor }) =>
      ok({
        credential: {
          id: CREDENTIAL_ID,
          serviceAccountId,
          name,
          kind: "api_token",
          status: "active",
          tokenPrefix: "cld_live_preview",
          scopes: scopes ?? [],
          expiresAt: expiresAt ?? null,
          lastUsedAt: null,
          createdBy: actor.id,
          createdAt: "2026-09-02T00:00:00.000Z",
          revokedAt: null,
          revokedBy: null,
        },
        token: "cld_live_preview.only-once-secret",
      }),
    listOverview: async () => ({ items: [], page: 1, perPage: 500, total: 0, hasNext: false }),
    getOverview: async () => null,
    revoke: async () => ok(),
  },
  mandates: {
    list: async ({ pagination }) => ({
      items: [],
      page: pagination?.page ?? 1,
      perPage: pagination?.perPage ?? 50,
      total: 0,
      hasNext: false,
    }),
  },
  audit: { record: async () => undefined },
  avatars: {
    state: async () => null,
    update: async () => ({ ok: false, error: "not stubbed", status: 400 }),
    clear: async () => ({ ok: false, error: "not stubbed", status: 404 }),
  },
  ...overrides,
});

describe("identity key administration", () => {
  test("administrative mutations retain OAuth write caps", async () => {
    let effects = 0;
    const mutationService = dependencies({
      rewrap: async () => {
        effects++;
        return 0;
      },
    });
    for (const scopes of [["read"], ["write"], ["admin"]]) {
      const scopedAdmin: MiddlewareHandler<AuthContext> = async (c, next) => {
        c.set("user", admin);
        c.set("oauthScopes", scopes);
        await next();
      };
      const routes = createAdminIdentityRoutes(scopedAdmin, mutationService);
      expect((await routes.request("/keys")).status).toBe(200);
      expect((await routes.request("/keys/rewrap", { method: "POST" })).status).toBe(scopes[0] === "read" ? 403 : 200);
      if (scopes[0] === "read") {
        for (const [method, path] of [
          ["POST", "/service-accounts"],
          ["PATCH", `/service-accounts/${STANDALONE_ID}`],
          ["POST", `/service-accounts/${STANDALONE_ID}/api-keys`],
          ["POST", "/workloads/grids/credentials"],
          ["PATCH", "/workloads/grids"],
          ["DELETE", `/workloads/grids/credentials/${CREDENTIAL_ID}`],
          ["POST", `/keys/${CREDENTIAL_ID}/revoke`],
        ])
          expect((await routes.request(path!, { method })).status).toBe(403);
      }
    }
    expect(effects).toBe(2);
  });

  test("refuses the reserved inference scope on standalone API keys", async () => {
    const routes = createAdminIdentityRoutes(authenticateAdmin, dependencies());
    const response = await routes.request(`/service-accounts/${STANDALONE_ID}/api-keys`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "forbidden", scopes: ["ai:inference"] }),
    });
    expect(response.status).toBe(400);
  });
  test("names of agents and API keys hold 120 characters; a longer one is refused before anything is created", async () => {
    let created = 0;
    const base = dependencies();
    const routes = createAdminIdentityRoutes(
      authenticateAdmin,
      dependencies({
        serviceAccounts: {
          ...base.serviceAccounts,
          createStandalone: async (input) => {
            created++;
            return base.serviceAccounts.createStandalone(input);
          },
        },
        credentials: {
          ...base.credentials,
          createStandaloneApiToken: async (input) => {
            created++;
            return base.credentials.createStandaloneApiToken(input);
          },
        },
      }),
    );
    const post = (path: string, body: unknown) =>
      routes.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const keys = `/service-accounts/${STANDALONE_ID}/api-keys`;
    expect((await post("/service-accounts", { name: "a".repeat(121), kind: "agent" })).status).toBe(400);
    expect((await post(keys, { name: "k".repeat(121) })).status).toBe(400);
    expect(created).toBe(0);
    expect((await post("/service-accounts", { name: "a".repeat(120), kind: "agent" })).status).toBe(201);
    expect((await post(keys, { name: "k".repeat(120) })).status).toBe(201);
    expect(created).toBe(2);
  });
  test("P15: omitted scopes reach issuance; explicit scopes are preserved", async () => {
    const base = dependencies();
    const calls: Array<{ scopes?: string[]; access?: string }> = [];
    const routes = createAdminIdentityRoutes(
      authenticateAdmin,
      dependencies({
        credentials: {
          ...base.credentials,
          createStandaloneApiToken: async (input) => {
            calls.push(input);
            return base.credentials.createStandaloneApiToken(input);
          },
        },
      }),
    );
    for (const body of [{ name: "ci" }, { name: "ci", access: "full" }, { name: "ci", access: "full", scopes: ["read"] }]) {
      const response = await routes.request(`/service-accounts/${STANDALONE_ID}/api-keys`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(201);
      expect(calls.at(-1)?.scopes).toEqual(body.scopes);
      expect(calls.at(-1)?.access).toBe("full");
    }
  });
  test("an explicitly empty scope list is still refused; it could never enter an application", async () => {
    const routes = createAdminIdentityRoutes(authenticateAdmin, dependencies());
    for (const body of [
      { name: "ci", scopes: [] },
      { name: "ci", access: "full", scopes: [] },
    ]) {
      const response = await routes.request(`/service-accounts/${STANDALONE_ID}/api-keys`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
    }
  });
  test("lists and revokes only the API keys of the named standalone account", async () => {
    const base = dependencies();
    const created = await base.credentials.createStandaloneApiToken({ serviceAccountId: STANDALONE_ID, actor: admin, name: "ci" });
    if (!created.ok) throw new Error("Test credential setup failed");
    const overview = {
      ...created.data.credential,
      serviceAccount: standaloneAccount(),
      owner: { type: "standalone" as const, serviceAccountId: STANDALONE_ID, name: "Release robot", kind: "agent" as const },
    };
    const filters: unknown[] = [];
    const revoked: string[] = [];
    const routes = createAdminIdentityRoutes(
      authenticateAdmin,
      dependencies({
        credentials: {
          ...base.credentials,
          listOverview: async (input) => {
            filters.push(input?.filter);
            return { items: [overview], page: 1, perPage: 100, total: 1, hasNext: false };
          },
          getOverview: async () => overview,
          revoke: async ({ credentialId }) => {
            revoked.push(credentialId);
            return ok();
          },
        },
      }),
    );
    const listed = await routes.request(`/service-accounts/${STANDALONE_ID}/api-keys`);
    expect(listed.status).toBe(200);
    expect(JSON.stringify(await listed.json())).not.toContain("only-once-secret");
    expect(filters).toEqual([{ serviceAccountId: STANDALONE_ID, serviceAccountKind: standaloneAccount().kind }]);
    expect((await routes.request(`/service-accounts/${SERVICE_ACCOUNT_ID}/api-keys`)).status).toBe(404);
    const other = await routes.request(`/service-accounts/${SERVICE_ACCOUNT_ID}/api-keys/${CREDENTIAL_ID}`, { method: "DELETE" });
    expect(other.status).toBe(404);
    expect(revoked).toEqual([]);
    const own = await routes.request(`/service-accounts/${STANDALONE_ID}/api-keys/${CREDENTIAL_ID}`, { method: "DELETE" });
    expect(own.status).toBe(200);
    expect(revoked).toEqual([CREDENTIAL_ID]);
  });
  test("lists a resource-bound account's keys for its record; a person's delegated account stays out", async () => {
    const base = dependencies();
    type Account = NonNullable<Awaited<ReturnType<Dependencies["serviceAccounts"]["get"]>>>;
    const kinds: Record<string, Account> = {
      [SERVICE_ACCOUNT_ID]: {
        ...standaloneAccount(),
        id: SERVICE_ACCOUNT_ID,
        name: "Postfach Einkauf",
        kind: "resource_bound",
        appId: "mail",
      },
      [CREDENTIAL_ID]: { ...standaloneAccount(), id: CREDENTIAL_ID, kind: "user_delegated", delegatedUserId: ADMIN_ID },
    };
    const filters: unknown[] = [];
    const routes = createAdminIdentityRoutes(
      authenticateAdmin,
      dependencies({
        serviceAccounts: { ...base.serviceAccounts, get: async ({ id }) => kinds[id] ?? null },
        credentials: {
          ...base.credentials,
          listOverview: async (input) => {
            filters.push(input?.filter);
            return { items: [], page: 1, perPage: 50, total: 0, hasNext: false };
          },
        },
      }),
    );
    const listed = await routes.request(`/service-accounts/${SERVICE_ACCOUNT_ID}/api-keys?page=2&perPage=50`);
    expect(listed.status).toBe(200);
    expect(filters).toEqual([{ serviceAccountId: SERVICE_ACCOUNT_ID, serviceAccountKind: "resource_bound" }]);
    expect((await routes.request(`/service-accounts/${CREDENTIAL_ID}/api-keys`)).status).toBe(404);
  });
  test("OpenAPI deprecates explicit standalone key scopes", async () => {
    const spec = await generateSpecs(createAdminIdentityRoutes(authenticateAdmin, dependencies()));
    expect(spec.paths?.["/service-accounts/{id}/api-keys"]?.post?.requestBody).toMatchObject({
      content: {
        "application/json": {
          schema: {
            properties: {
              scopes: {
                deprecated: true,
                description: "New keys act as their account; omit scopes.",
              },
            },
          },
        },
      },
    });
  });
  test("models purpose uses the administrator creation boundary and refuses mixed scopes", async () => {
    const routes = createAdminIdentityRoutes(authenticateAdmin, dependencies());
    for (const scopes of [[], ["files:read"]]) {
      const response = await routes.request(`/service-accounts/${STANDALONE_ID}/api-keys`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Model worker", access: "models", scopes }),
      });
      expect(response.status).toBe(scopes.length ? 400 : 201);
      if (!scopes.length) expect(await response.json()).toMatchObject({ credential: { scopes: ["ai:inference"] } });
    }
  });
  test("requires an administrator by default", async () => {
    expect((await createAdminIdentityRoutes().request("/keys")).status).toBe(401);
  });

  test("returns only operational key metadata", async () => {
    const routes = createAdminIdentityRoutes(
      pass,
      dependencies({
        status: async () => [
          {
            purpose: "session",
            state: "active",
            kid: "00000000-0000-4000-8000-000000000000",
            alg: "RS256",
            encryptionKeyId: "0123456789abcdef",
            createdAt: "2026-09-01T00:00:00.000Z",
            activateAt: "2026-09-01T00:00:00.000Z",
            signUntil: "2026-10-01T00:00:00.000Z",
            verifyUntil: "2026-10-02T00:00:00.000Z",
            revokedAt: null,
          },
        ],
        rewrap: async () => 0,
        revoke: async () => false,
      }),
    );
    const body = await (await routes.request("/keys")).json();
    expect(body.keys[0]).toEqual(expect.objectContaining({ purpose: "session", state: "active", alg: "RS256" }));
    expect(body.mandateMetrics).toEqual(
      expect.objectContaining({
        issue_allowed: expect.any(Number),
        issue_denied_policy: expect.any(Number),
        issue_denied_subject: expect.any(Number),
      }),
    );
    expect(JSON.stringify(body)).not.toContain("private");
  });

  test("rewraps and revokes through bounded commands", async () => {
    const revoked: Array<{ kid: string; reason: string }> = [];
    const routes = createAdminIdentityRoutes(
      pass,
      dependencies({
        apps: async () => [{ id: "inventory", name: "Inventory" }],
        status: async () => [],
        rewrap: async () => 3,
        revoke: async (input) => {
          revoked.push(input);
          return true;
        },
      }),
    );

    expect(await (await routes.request("/keys/rewrap", { method: "POST" })).json()).toEqual({ rewrapped: 3 });
    const response = await routes.request("/keys/00000000-0000-4000-8000-000000000000/revoke", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "suspected exposure" }),
    });
    expect(response.status).toBe(200);
    expect(revoked).toEqual([{ kid: "00000000-0000-4000-8000-000000000000", reason: "suspected exposure" }]);
  });

  test("provisions one app-bound credential with only explicit workload scopes", async () => {
    const accountInputs: Array<Parameters<Dependencies["serviceAccounts"]["getOrCreateResourceBound"]>[0]> = [];
    const credentialInputs: Array<Parameters<Dependencies["credentials"]["createResourceApiToken"]>[0]> = [];
    const base = dependencies();
    const routes = createAdminIdentityRoutes(
      authenticateAdmin,
      dependencies({
        serviceAccounts: {
          ...base.serviceAccounts,
          getOrCreateResourceBound: async (input) => {
            accountInputs.push(input);
            return base.serviceAccounts.getOrCreateResourceBound(input);
          },
        },
        credentials: {
          ...base.credentials,
          createResourceApiToken: async (input) => {
            credentialInputs.push(input);
            return base.credentials.createResourceApiToken(input);
          },
        },
      }),
    );

    const response = await routes.request("/workloads/mail/credentials", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "mail background", scopes: ["identity:invoke"] }),
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      credential: { id: CREDENTIAL_ID, scopes: ["identity:invoke"], tokenPrefix: "cld_live_preview" },
      token: "cld_live_preview.only-once-secret",
    });
    expect(accountInputs).toEqual([
      {
        name: "mail workload",
        appId: "mail",
        resourceType: "cloud.app",
        resourceId: "mail",
        createdBy: ADMIN_ID,
      },
    ]);
    expect(credentialInputs).toHaveLength(1);
    expect(credentialInputs[0]).toMatchObject({ serviceAccountId: SERVICE_ACCOUNT_ID, actor: admin, scopes: ["identity:invoke"] });
  });

  test("rejects unknown or duplicate scopes before provisioning", async () => {
    let called = false;
    const base = dependencies();
    const routes = createAdminIdentityRoutes(
      authenticateAdmin,
      dependencies({
        serviceAccounts: {
          ...base.serviceAccounts,
          getOrCreateResourceBound: async (input) => {
            called = true;
            return base.serviceAccounts.getOrCreateResourceBound(input);
          },
        },
      }),
    );

    for (const scopes of [["mail:send"], ["identity:oauth-issue"], ["identity:invoke", "identity:invoke"]]) {
      const response = await routes.request("/workloads/mail/credentials", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "invalid", scopes }),
      });
      expect(response.status).toBe(400);
    }
    expect(called).toBeFalse();
  });

  test("lists metadata without secrets and only revokes credentials bound to the requested app", async () => {
    const base = dependencies();
    const credentialResult = await base.credentials.createResourceApiToken({
      serviceAccountId: SERVICE_ACCOUNT_ID,
      actor: admin,
      name: "mail background",
      scopes: ["identity:invoke"],
    });
    if (!credentialResult.ok) throw new Error("Test credential setup failed");
    const serviceAccountResult = await base.serviceAccounts.getOrCreateResourceBound({
      name: "mail workload",
      appId: "mail",
      resourceType: "cloud.app",
      resourceId: "mail",
    });
    if (!serviceAccountResult.ok) throw new Error("Test service account setup failed");
    const overview = {
      ...credentialResult.data.credential,
      serviceAccount: serviceAccountResult.data,
      owner: { type: "resource" as const, appId: "mail", resourceType: "cloud.app", resourceId: "mail" },
    };
    const revoked: string[] = [];
    const routes = createAdminIdentityRoutes(
      authenticateAdmin,
      dependencies({
        credentials: {
          ...base.credentials,
          listOverview: async () => ({ items: [overview], page: 1, perPage: 500, total: 1, hasNext: false }),
          getOverview: async () => overview,
          revoke: async ({ credentialId }) => {
            revoked.push(credentialId);
            return ok();
          },
        },
      }),
    );

    const listed = await routes.request("/workloads/mail/credentials");
    expect(listed.status).toBe(200);
    expect(JSON.stringify(await listed.json())).not.toContain("only-once-secret");

    const wrongApp = await routes.request(`/workloads/oauth/credentials/${CREDENTIAL_ID}`, { method: "DELETE" });
    expect(wrongApp.status).toBe(404);
    expect(revoked).toEqual([]);

    const correctApp = await routes.request(`/workloads/mail/credentials/${CREDENTIAL_ID}`, { method: "DELETE" });
    expect(correctApp.status).toBe(200);
    expect(await correctApp.json()).toEqual({ revoked: true });
    expect(revoked).toEqual([CREDENTIAL_ID]);
  });

  test("lists mandates through a bounded administrator scope", async () => {
    const calls: unknown[] = [];
    const routes = createAdminIdentityRoutes(
      authenticateAdmin,
      dependencies({
        mandates: {
          list: async (input) => {
            calls.push(input);
            return { items: [], page: 2, perPage: 100, total: 0, hasNext: false };
          },
        },
      }),
    );

    const response = await routes.request("/mandates?page=2&perPage=100&ownerAppId=mail&state=paused");
    expect(response.status).toBe(200);
    expect(calls).toEqual([
      {
        scope: { kind: "admin" },
        pagination: { page: 2, perPage: 100 },
        filter: { ownerAppId: "mail", state: "paused" },
      },
    ]);
    expect((await routes.request("/mandates?perPage=101")).status).toBe(400);
  });
});

test("registered workload apps are admin-only and return no credentials", async () => {
  expect((await createAdminIdentityRoutes().request("/workloads")).status).toBe(401);
  const response = await createAdminIdentityRoutes(authenticateAdmin, dependencies()).request("/workloads");
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store, no-transform");
  expect(await response.json()).toEqual([{ id: "inventory", name: "Inventory" }]);
});

test("lists app credentials across apps with bounded pagination and admin access", async () => {
  expect((await createAdminIdentityRoutes().request("/workloads/credentials")).status).toBe(401);
  const base = dependencies();
  let received: Parameters<typeof base.credentials.listOverview>[0];
  const routes = createAdminIdentityRoutes(
    authenticateAdmin,
    dependencies({
      credentials: {
        ...base.credentials,
        listOverview: async (input) => {
          received = input;
          return { items: [], page: 2, perPage: 20, total: 0, hasNext: false };
        },
      },
    }),
  );
  const response = await routes.request("/workloads/credentials?page=2&perPage=20");
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store, no-transform");
  expect(received).toEqual({
    pagination: { page: 2, perPage: 20 },
    filter: { serviceAccountKind: "resource_bound", resourceType: "cloud.app" },
  });
  expect((await routes.request("/workloads/credentials?perPage=501")).status).toBe(400);
});

describe("standalone service accounts", () => {
  test("creates an account with the requested kind, audits it, and starts it without credentials", async () => {
    const base = dependencies();
    const created: Parameters<Dependencies["serviceAccounts"]["createStandalone"]>[0][] = [];
    const audited: Parameters<Dependencies["audit"]["record"]>[0][] = [];
    const routes = createAdminIdentityRoutes(
      authenticateAdmin,
      dependencies({
        serviceAccounts: {
          ...base.serviceAccounts,
          createStandalone: async (input) => {
            created.push(input);
            return base.serviceAccounts.createStandalone(input);
          },
        },
        audit: {
          record: async (event) => {
            audited.push(event);
          },
        },
      }),
    );
    expect((await createAdminIdentityRoutes().request("/service-accounts", { method: "POST" })).status).toBe(401);

    const response = await routes.request("/service-accounts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Release agent", kind: "agent" }),
    });
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body).toMatchObject({ id: STANDALONE_ID, kind: "agent", status: "active", delegatedUserId: null, appId: null });
    expect(JSON.stringify(body)).not.toContain("secret");
    expect(created).toEqual([{ name: "Release agent", kind: "agent", createdBy: ADMIN_ID }]);
    expect(audited[0]).toMatchObject({ action: "service_account.create", actor: { userId: ADMIN_ID }, target: { id: STANDALONE_ID } });

    const defaulted = await routes.request("/service-accounts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Integration" }),
    });
    expect(defaulted.status).toBe(201);
    expect(created[1]?.kind).toBe("standalone");

    const rejected = await routes.request("/service-accounts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Bound", kind: "resource_bound" }),
    });
    expect(rejected.status).toBe(400);
    expect(created).toHaveLength(2);
  });

  test("lists and reads only standalone kinds", async () => {
    const base = dependencies();
    let received: Parameters<Dependencies["serviceAccounts"]["listStandalone"]>[0] | undefined;
    const routes = createAdminIdentityRoutes(
      authenticateAdmin,
      dependencies({
        serviceAccounts: {
          ...base.serviceAccounts,
          listStandalone: async (input) => {
            received = input;
            return base.serviceAccounts.listStandalone(input);
          },
          get: async ({ id }) =>
            id === STANDALONE_ID
              ? standaloneAccount()
              : id === SERVICE_ACCOUNT_ID
                ? standaloneAccount({ id, kind: "resource_bound", appId: "mail", resourceType: "cloud.app", resourceId: "mail" })
                : null,
        },
      }),
    );
    const list = await routes.request("/service-accounts?kind=agent&status=active&perPage=20");
    expect(list.status).toBe(200);
    expect(received).toEqual({ page: 1, perPage: 20, kind: "agent", status: "active" });
    expect(await list.json()).toMatchObject({ items: [{ id: STANDALONE_ID, kind: "agent" }], total: 1 });
    expect((await routes.request("/service-accounts?kind=user_delegated")).status).toBe(400);

    expect((await routes.request(`/service-accounts/${STANDALONE_ID}`)).status).toBe(200);
    expect((await routes.request(`/service-accounts/${SERVICE_ACCOUNT_ID}`)).status).toBe(404);
    expect((await routes.request(`/service-accounts/${CREDENTIAL_ID}`)).status).toBe(404);
  });

  test("disables an account centrally and mints an API key only for standalone kinds", async () => {
    const base = dependencies();
    const statusChanges: Parameters<Dependencies["serviceAccounts"]["setStatus"]>[0][] = [];
    const audited: string[] = [];
    const routes = createAdminIdentityRoutes(
      authenticateAdmin,
      dependencies({
        serviceAccounts: {
          ...base.serviceAccounts,
          setStatus: async (input) => {
            statusChanges.push(input);
            return ok(input.status);
          },
        },
        audit: {
          record: async (event) => {
            audited.push(event.action);
          },
        },
      }),
    );
    const disabled = await routes.request(`/service-accounts/${STANDALONE_ID}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "disabled" }),
    });
    expect(disabled.status).toBe(200);
    expect(await disabled.json()).toMatchObject({ id: STANDALONE_ID, status: "disabled" });
    expect(statusChanges).toEqual([{ id: STANDALONE_ID, status: "disabled" }]);
    expect(audited).toEqual(["service_account.disable"]);
    expect(
      (
        await routes.request(`/service-accounts/${SERVICE_ACCOUNT_ID}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ status: "disabled" }),
        })
      ).status,
    ).toBe(404);
    expect(statusChanges).toHaveLength(1);

    const key = await routes.request(`/service-accounts/${STANDALONE_ID}/api-keys`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "ci", scopes: ["read"] }),
    });
    expect(key.status).toBe(201);
    expect(await key.json()).toMatchObject({
      credential: { serviceAccountId: STANDALONE_ID, scopes: ["read"] },
      token: expect.any(String),
    });
  });
});

test("an account from before the changeover is read and blocked here, and one that waits for its app stays waiting", async () => {
  const base = dependencies();
  const audited: unknown[] = [];
  const routes = createAdminIdentityRoutes(
    authenticateAdmin,
    dependencies({
      serviceAccounts: {
        ...base.serviceAccounts,
        get: async ({ id }) =>
          standaloneAccount({ id, name: "Import", kind: "resource_bound", status: "waiting", appId: "inventory", resourceType: "item" }),
        isFromBeforeChangeover: async ({ id }) => id === SERVICE_ACCOUNT_ID,
        setStatus: async ({ status }) =>
          status === "active" ? fail({ code: "SERVICE_ACCOUNT_WAITING", status: 409, message: "Waits for its app." }) : ok(status),
      },
      audit: {
        record: async (event) => {
          audited.push(event);
        },
      },
    }),
  );
  const patch = (id: string, status: string) =>
    routes.request(`/service-accounts/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status }),
    });
  expect(await (await routes.request(`/service-accounts/${SERVICE_ACCOUNT_ID}`)).json()).toMatchObject({ status: "waiting" });
  const enabled = await patch(SERVICE_ACCOUNT_ID, "active");
  expect(enabled.status).toBe(409);
  expect(await enabled.json()).toMatchObject({ code: "SERVICE_ACCOUNT_WAITING" });
  expect(audited).toEqual([]);
  expect(await (await patch(SERVICE_ACCOUNT_ID, "disabled")).json()).toMatchObject({ id: SERVICE_ACCOUNT_ID, status: "disabled" });
  expect(audited).toMatchObject([{ action: "service_account.disable" }]);
  // Nobody sets the wait by hand, and an account of an object from after the changeover stays with its app.
  expect((await patch(SERVICE_ACCOUNT_ID, "waiting")).status).toBe(400);
  expect((await patch(CREDENTIAL_ID, "disabled")).status).toBe(404);
  expect((await routes.request(`/service-accounts/${CREDENTIAL_ID}`)).status).toBe(404);
});

test("admin can restore the exact app workload account without issuing a token", async () => {
  const base = dependencies();
  const writes: unknown[] = [];
  const routes = createAdminIdentityRoutes(
    authenticateAdmin,
    dependencies({
      serviceAccounts: {
        ...base.serviceAccounts,
        setStatus: async (input) => {
          writes.push(input);
          return ok(input.status);
        },
      },
    }),
  );
  for (const status of ["disabled", "active"]) {
    const response = await routes.request("/workloads/inventory", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ appId: "inventory", status });
  }
  expect(writes).toEqual([
    { id: SERVICE_ACCOUNT_ID, status: "disabled" },
    { id: SERVICE_ACCOUNT_ID, status: "active" },
  ]);
});
