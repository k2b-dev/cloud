import { describe, expect, test } from "bun:test";
import { fail, ok } from "@k2b/stdlib";
import type { MiddlewareHandler } from "hono";
import { factsOfSort } from "../../../../scripts/fixtures/service-account-facts";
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
type StoredAccount = NonNullable<Awaited<ReturnType<Dependencies["serviceAccounts"]["getByResource"]>>>;
type ShownAccount = Awaited<ReturnType<Dependencies["serviceAccounts"]["listStandalone"]>>["items"][number];
const storedAccount = (overrides: Partial<StoredAccount> = {}): StoredAccount => ({
  id: STANDALONE_ID,
  name: "Release bot",
  owner: { kind: "organization" },
  access: "own",
  managedBy: null,
  status: "active",
  appId: null,
  resourceType: null,
  resourceId: null,
  createdBy: ADMIN_ID,
  createdAt: "2026-09-02T00:00:00.000Z",
  ...overrides,
});
const shownAccount = (overrides: Partial<ShownAccount> = {}): ShownAccount => ({
  id: STANDALONE_ID,
  name: "Release bot",
  status: "active",
  waitsForApp: false,
  owner: { kind: "organization" },
  managedBy: null,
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
      ...storedAccount(),
      id: SERVICE_ACCOUNT_ID,
      ...factsOfSort("resource_bound"),
      appId,
      resourceType,
      resourceId,
    }),
    getOrCreateResourceBound: async ({ name, appId, resourceType, resourceId, createdBy }) =>
      ok({
        id: SERVICE_ACCOUNT_ID,
        name,
        owner: { kind: "resource", ref: { type: resourceType, id: resourceId } },
        access: "own",
        managedBy: null,
        status: "active",
        appId,
        resourceType,
        resourceId,
        createdBy: createdBy ?? null,
        createdAt: "2026-09-02T00:00:00.000Z",
      }),
    createStandalone: async ({ name, createdBy }) => ok(storedAccount({ name, createdBy: createdBy ?? null })),
    listStandalone: async () => ({ items: [shownAccount()], page: 1, perPage: 100, total: 1, hasNext: false }),
    get: async ({ id }) => (id === STANDALONE_ID ? storedAccount() : null),
    getForAdmin: async ({ id }) => (id === STANDALONE_ID ? shownAccount() : null),
    setStatus: async ({ status }) => ok(status),
  },
  credentials: {
    createStandaloneApiToken: async ({ serviceAccountId, name, expiresAt, actor }) =>
      ok({
        credential: {
          id: CREDENTIAL_ID,
          serviceAccountId,
          name,
          kind: "api_token",
          status: "active",
          state: "active",
          tokenPrefix: "cld_standalone_preview",
          scopes: null,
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
          state: "active",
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

  test("keys of an account have no scopes and no purpose: the former fields are refused before a key exists", async () => {
    const base = dependencies();
    const issued: unknown[] = [];
    const routes = createAdminIdentityRoutes(
      authenticateAdmin,
      dependencies({
        credentials: {
          ...base.credentials,
          createStandaloneApiToken: async (input) => {
            issued.push(input);
            return base.credentials.createStandaloneApiToken(input);
          },
        },
      }),
    );
    const post = (body: unknown) =>
      routes.request(`/service-accounts/${STANDALONE_ID}/api-keys`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    for (const former of [{ access: "models" }, { access: "full" }, { scopes: ["ai:inference"] }, { scopes: ["read"] }, { scopes: [] }])
      expect((await post({ name: "ci", ...former })).status).toBe(400);
    expect(issued).toEqual([]);
    const created = await post({ name: "ci" });
    expect(created.status).toBe(201);
    expect(issued).toEqual([{ serviceAccountId: STANDALONE_ID, name: "ci", actor: admin, expiresAt: undefined }]);
    const { credential } = await created.json();
    expect(credential).toMatchObject({ serviceAccountId: STANDALONE_ID, name: "ci" });
    expect(credential).not.toHaveProperty("scopes");
  });
  test("names of accounts and API keys hold 120 characters; a longer one is refused before anything is created", async () => {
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
    expect((await post("/service-accounts", { name: "a".repeat(121) })).status).toBe(400);
    expect((await post(keys, { name: "k".repeat(121) })).status).toBe(400);
    expect(created).toBe(0);
    expect((await post("/service-accounts", { name: "a".repeat(120) })).status).toBe(201);
    expect((await post(keys, { name: "k".repeat(120) })).status).toBe(201);
    expect(created).toBe(2);
  });
  test("lists and revokes only the API keys of the named account", async () => {
    const base = dependencies();
    const created = await base.credentials.createStandaloneApiToken({ serviceAccountId: STANDALONE_ID, actor: admin, name: "ci" });
    if (!created.ok) throw new Error("Test credential setup failed");
    const overview = {
      ...created.data.credential,
      serviceAccount: storedAccount(),
      owner: { kind: "organization" as const },
      waitsForApp: false,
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
    const page = await listed.json();
    expect(JSON.stringify(page)).not.toContain("only-once-secret");
    expect(page.items[0]).toMatchObject({
      serviceAccount: { id: STANDALONE_ID, name: "Release bot", status: "active", waitsForApp: false },
      owner: { kind: "organization" },
    });
    expect(page.items[0]).not.toHaveProperty("scopes");
    expect(page.items[0].serviceAccount).not.toHaveProperty("kind");
    expect(filters).toEqual([{ serviceAccountId: STANDALONE_ID, ownAccountsOfPeople: "include" }]);
    expect((await routes.request(`/service-accounts/${SERVICE_ACCOUNT_ID}/api-keys`)).status).toBe(404);
    const other = await routes.request(`/service-accounts/${SERVICE_ACCOUNT_ID}/api-keys/${CREDENTIAL_ID}`, { method: "DELETE" });
    expect(other.status).toBe(404);
    expect(revoked).toEqual([]);
    const own = await routes.request(`/service-accounts/${STANDALONE_ID}/api-keys/${CREDENTIAL_ID}`, { method: "DELETE" });
    expect(own.status).toBe(200);
    expect(revoked).toEqual([CREDENTIAL_ID]);
  });
  test("lists the keys of an account of an object and of a person as well; an unknown account has none", async () => {
    const base = dependencies();
    const accounts: Record<string, StoredAccount> = {
      [SERVICE_ACCOUNT_ID]: storedAccount({ id: SERVICE_ACCOUNT_ID, ...factsOfSort("resource_bound"), appId: "mail" }),
      [CREDENTIAL_ID]: storedAccount({ id: CREDENTIAL_ID, ...factsOfSort("user_delegated", { userId: ADMIN_ID }) }),
    };
    const filters: unknown[] = [];
    const routes = createAdminIdentityRoutes(
      authenticateAdmin,
      dependencies({
        serviceAccounts: { ...base.serviceAccounts, get: async ({ id }) => accounts[id] ?? null },
        credentials: {
          ...base.credentials,
          listOverview: async (input) => {
            filters.push(input?.filter);
            return { items: [], page: 1, perPage: 50, total: 0, hasNext: false };
          },
        },
      }),
    );
    expect((await routes.request(`/service-accounts/${SERVICE_ACCOUNT_ID}/api-keys?page=2&perPage=50`)).status).toBe(200);
    expect((await routes.request(`/service-accounts/${CREDENTIAL_ID}/api-keys`)).status).toBe(200);
    expect(filters).toEqual([
      { serviceAccountId: SERVICE_ACCOUNT_ID, ownAccountsOfPeople: "include" },
      { serviceAccountId: CREDENTIAL_ID, ownAccountsOfPeople: "include" },
    ]);
    expect((await routes.request(`/service-accounts/${STANDALONE_ID}/api-keys`)).status).toBe(404);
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
      waitsForApp: false,
      owner: { kind: "resource" as const, ref: { type: "cloud.app", id: "mail" } },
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
  expect(received).toEqual({ pagination: { page: 2, perPage: 20 }, filter: { owner: "object", resourceType: "cloud.app" } });
  const ofOneApp = await routes.request("/workloads/inventory/credentials?page=1&perPage=10");
  expect(ofOneApp.status).toBe(200);
  expect(received).toEqual({
    pagination: { page: 1, perPage: 10 },
    filter: { owner: "object", appId: "inventory", resourceType: "cloud.app", resourceId: "inventory" },
  });
  expect((await routes.request("/workloads/credentials?perPage=501")).status).toBe(400);
});

describe("service accounts", () => {
  const send = (routes: ReturnType<typeof createAdminIdentityRoutes>, method: string, path: string, body: unknown) =>
    routes.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  test("creates an account of the organization without asking for a kind, audits it, and starts it without credentials", async () => {
    const base = dependencies();
    const created: unknown[] = [];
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
    for (const kind of ["agent", "standalone", "resource_bound"])
      expect((await send(routes, "POST", "/service-accounts", { name: "Release bot", kind })).status).toBe(400);
    expect(created).toEqual([]);

    const response = await send(routes, "POST", "/service-accounts", { name: "Release bot" });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(shownAccount());
    expect(created).toEqual([{ name: "Release bot", createdBy: ADMIN_ID }]);
    expect(audited[0]).toMatchObject({ action: "service_account.create", actor: { userId: ADMIN_ID }, target: { id: STANDALONE_ID } });
  });

  test("lists accounts of the organization without a kind to filter by, and answers any account by its ID", async () => {
    const base = dependencies();
    let received: unknown;
    const ofObject = shownAccount({ id: SERVICE_ACCOUNT_ID, owner: { kind: "resource", ref: { type: "mail.mailbox", id: "m_1" } } });
    const routes = createAdminIdentityRoutes(
      authenticateAdmin,
      dependencies({
        serviceAccounts: {
          ...base.serviceAccounts,
          listStandalone: async (input) => {
            received = input;
            return base.serviceAccounts.listStandalone(input);
          },
          getForAdmin: async ({ id }) => (id === STANDALONE_ID ? shownAccount() : id === SERVICE_ACCOUNT_ID ? ofObject : null),
        },
      }),
    );
    const list = await routes.request("/service-accounts?status=active&perPage=20");
    expect(list.status).toBe(200);
    expect(received).toEqual({ page: 1, perPage: 20, status: "active" });
    expect(await list.json()).toMatchObject({ items: [shownAccount()], total: 1 });
    expect((await routes.request("/service-accounts?kind=agent")).status).toBe(400);

    expect(await (await routes.request(`/service-accounts/${STANDALONE_ID}`)).json()).toEqual(shownAccount());
    expect(await (await routes.request(`/service-accounts/${SERVICE_ACCOUNT_ID}`)).json()).toEqual(ofObject);
    expect((await routes.request(`/service-accounts/${CREDENTIAL_ID}`)).status).toBe(404);
  });

  test("disables and enables an account of every owner; the status that it has afterwards is the answer", async () => {
    const base = dependencies();
    const audited: unknown[] = [];
    const accounts: Record<string, ShownAccount> = {
      [STANDALONE_ID]: shownAccount(),
      [SERVICE_ACCOUNT_ID]: shownAccount({
        id: SERVICE_ACCOUNT_ID,
        status: "waiting",
        waitsForApp: true,
        owner: { kind: "resource", ref: { type: "inventory.item", id: "i_1" } },
      }),
      [CREDENTIAL_ID]: shownAccount({
        id: CREDENTIAL_ID,
        owner: { kind: "person", userId: ADMIN_ID, uid: "ada", name: "Ada Example", mail: null },
      }),
    };
    const routes = createAdminIdentityRoutes(
      authenticateAdmin,
      dependencies({
        serviceAccounts: {
          ...base.serviceAccounts,
          get: async ({ id }) => (accounts[id] ? storedAccount({ id }) : null),
          getForAdmin: async ({ id }) => accounts[id] ?? null,
          setStatus: async ({ id, status }) => {
            const account = accounts[id]!;
            if (account.status === "waiting" && status === "active")
              return fail({ code: "SERVICE_ACCOUNT_WAITING", status: 409, message: "Waits for its app." });
            accounts[id] = { ...account, status };
            return ok(status);
          },
        },
        audit: {
          record: async (event) => {
            audited.push(event);
          },
        },
      }),
    );
    const patch = (id: string, status: string) => send(routes, "PATCH", `/service-accounts/${id}`, { status });
    const enabled = await patch(SERVICE_ACCOUNT_ID, "active");
    expect(enabled.status).toBe(409);
    expect(await enabled.json()).toMatchObject({ code: "SERVICE_ACCOUNT_WAITING" });
    // Nobody sets the wait by hand.
    expect((await patch(SERVICE_ACCOUNT_ID, "waiting")).status).toBe(400);
    expect(audited).toEqual([]);
    for (const id of Object.keys(accounts)) expect(await (await patch(id, "disabled")).json()).toMatchObject({ id, status: "disabled" });
    expect(audited).toMatchObject(Object.keys(accounts).map((id) => ({ action: "service_account.disable", target: { id } })));
    expect(await (await patch(STANDALONE_ID, "active")).json()).toMatchObject({ status: "active" });
  });

  test("an account that an app keeps for something of its own is stopped here", async () => {
    const base = dependencies();
    const kept = storedAccount({
      owner: { kind: "resource", ref: { type: "inventory.item", id: "i_1" } },
      managedBy: { appId: "inventory", for: { type: "inventory.reminder", id: "r_1" } },
    });
    const changes: unknown[] = [];
    const routes = createAdminIdentityRoutes(
      authenticateAdmin,
      dependencies({
        serviceAccounts: {
          ...base.serviceAccounts,
          get: async () => kept,
          setStatus: async (input) => {
            changes.push(input);
            return ok(input.status);
          },
        },
      }),
    );
    for (const status of ["disabled", "active"])
      expect((await send(routes, "PATCH", `/service-accounts/${STANDALONE_ID}`, { status })).status).toBe(200);
    expect(changes).toEqual([
      { id: STANDALONE_ID, status: "disabled" },
      { id: STANDALONE_ID, status: "active" },
    ]);
  });

  test("an app's own account and one of Code are read here and stopped in their own place", async () => {
    const base = dependencies();
    const changes: unknown[] = [];
    const accounts: Record<string, StoredAccount> = {
      [STANDALONE_ID]: storedAccount({
        owner: { kind: "resource", ref: { type: "cloud.app", id: "inventory" } },
        managedBy: { appId: "inventory", for: null },
      }),
      [SERVICE_ACCOUNT_ID]: storedAccount({
        id: SERVICE_ACCOUNT_ID,
        managedBy: { appId: "core", for: { type: "core.code", id: "c_1" } },
      }),
    };
    const routes = createAdminIdentityRoutes(
      authenticateAdmin,
      dependencies({
        serviceAccounts: {
          ...base.serviceAccounts,
          get: async ({ id }) => accounts[id] ?? null,
          getForAdmin: async ({ id }) => (accounts[id] ? shownAccount({ id }) : null),
          setStatus: async (input) => {
            changes.push(input);
            return ok(input.status);
          },
        },
      }),
    );
    for (const [id, code] of [
      [STANDALONE_ID, "SERVICE_ACCOUNT_OF_APP"],
      [SERVICE_ACCOUNT_ID, "SERVICE_ACCOUNT_OF_CODE"],
    ] as const) {
      expect((await routes.request(`/service-accounts/${id}`)).status).toBe(200);
      for (const status of ["disabled", "active"]) {
        const refused = await send(routes, "PATCH", `/service-accounts/${id}`, { status });
        expect(refused.status).toBe(409);
        expect(await refused.json()).toMatchObject({ code });
      }
    }
    expect(changes).toEqual([]);
  });

  test("nobody but an administrator reaches an account, its keys or its picture", async () => {
    const asPerson: MiddlewareHandler<AuthContext> = async (c) => c.json({ message: "Administrator access required" }, 403);
    const routes = createAdminIdentityRoutes(asPerson, dependencies());
    const account = `/service-accounts/${STANDALONE_ID}`;
    for (const [method, path] of [
      ["GET", "/service-accounts"],
      ["POST", "/service-accounts"],
      ["GET", account],
      ["PATCH", account],
      ["GET", `${account}/api-keys`],
      ["POST", `${account}/api-keys`],
      ["DELETE", `${account}/api-keys/${CREDENTIAL_ID}`],
      ["GET", `${account}/avatar`],
      ["PUT", `${account}/avatar`],
      ["DELETE", `${account}/avatar`],
    ] as const) {
      expect((await routes.request(path, { method })).status).toBe(403);
      expect((await createAdminIdentityRoutes().request(path, { method })).status).toBe(401);
    }
  });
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
