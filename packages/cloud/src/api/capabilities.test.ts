import { describe, expect, jest, mock, setSystemTime, spyOn, test } from "bun:test";
import { err, fail, ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { generateKeyPair } from "jose";
import { z } from "zod";
import { useUnitClients } from "../../../../scripts/fixtures/unit-clients";
import { futureLibrary } from "../../test/future-capability-manifest";
import { compileCapabilities } from "../_internal/capabilities";
import {
  compileReviewFixture,
  outcomeCheckCases,
  receiptCases,
  reviewCases,
  reviewFixture,
} from "../_internal/capability-review.test-fixture";
import { CAPABILITY_DISCOVERY_TIMEOUT_MS, capabilityTimeoutMs } from "../_internal/capability-timeout";
import { person } from "../_internal/define-app.test-fixture";
import { resolveLiveCapabilityRegistryEntry } from "../_internal/registry";
import { CodeBridgeRefusal } from "../code/bridge-contract";
import { generateCodeSdk } from "../code/generator";
import * as runTokens from "../code/run-token";
import { RUNNER_PATHS, type RunnerCallResponse, RunnerCallResponseSchema } from "../code/runner-protocol";
import type { CodeSdkInvocation } from "../code/types";
import { env } from "../config/env";
import { CapabilityCatalogSchema, capabilityPage, capabilityResultSchema, defineCapabilities } from "../contracts/capabilities";
import type { AppRegistryEntry, CapabilityRegistryEntry } from "../contracts/registry";
import { sql } from "../runtime/clients";
import { stubConnections } from "../runtime/connections.test-fixture";
import { auth, type RequestAuthority } from "../server";
import { AppAccessDeniedError } from "../server/middleware/app-access";
import { sessionOriginGuard } from "../server/middleware/session-origin";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "../services/identity/constants";
import { type CloudInvocationClaims, signInvocationToken } from "../services/identity/invocation-token";
import type { withActiveIdentitySigner } from "../services/identity/key-ring";
import { serviceAccounts } from "../services/service-accounts";
import * as settings from "../services/settings";
import { loadCodeRunCalls } from "../ssr/code-page/calls";
import type { CodePageInvoke } from "../ssr/code-page/data";
import * as appRequests from "./authenticate-app-request";
import {
  createCapabilityRoutes as buildCapabilityRoutes,
  type CapabilityRouteDependencies,
  createCodeRunnerCallRoutes,
  loadCapabilityCatalogPage,
  dispatchCapability as performDispatch,
} from "./capabilities";
import * as capabilityStreams from "./capability-streams";

useUnitClients();

stubConnections({ appSecret: { current: "capability-stream-tests-only" } });

// The dispatcher records executions and idempotency claims through the store.
// This suite is a unit test of the dispatch path: keep it away from any database.
const executionStore = await import("../capabilities/executions");
let claimIdempotency: typeof executionStore.claimCapabilityIdempotency = async () => ({ state: "claimed" as const });
let recordExecution: typeof executionStore.recordCapabilityExecution = async () => crypto.randomUUID();
mock.module(new URL("../capabilities/executions.ts", import.meta.url).pathname, () => ({
  ...executionStore,
  recordCapabilityExecution: (input: Parameters<typeof recordExecution>[0]) => recordExecution(input),
  claimCapabilityIdempotency: (...args: Parameters<typeof claimIdempotency>) => claimIdempotency(...args),
  completeCapabilityClaim: async () => undefined,
  releaseCapabilityClaim: async () => undefined,
  markCapabilityClaimUncertain: async () => undefined,
  resolveCapabilityClaim: async (resolve: Promise<void>) => {
    await resolve;
  },
}));
// Who shares a claim is a question to the database, see claims.integration.test.ts.
spyOn(serviceAccounts, "ownActors").mockImplementation(async (actor) => [actor]);

const compiled = compileCapabilities(
  "demo",
  defineCapabilities({
    protocolVersion: 3,
    commands: { compose: { title: "Compose", description: "Open the editor.", path: "/app/demo", input: z.object({}).strict() } },
    types: { item: { title: "Item", description: "One demo item." } },
    queries: {
      get: {
        title: "Get item",
        description: "Return one demo item.",
        input: z.object({ id: z.string().describe("Stable item id.") }).strict(),
        data: z.object({ id: z.string() }).strict(),
        openWorld: false,
        run: async ({ id }) => ok({ data: { id } }),
      },
    },
    actions: {
      rename: {
        title: "Rename item",
        description: "Rename one demo item.",
        input: z.object({ id: z.string().describe("Stable item id."), name: z.string().describe("New item name.") }).strict(),
        data: z.object({ id: z.string(), name: z.string() }).strict(),
        destructive: false,
        openWorld: false,
        idempotency: "none",
        approval: "rememberable",
        review: async ({ id, name }) => ok({ message: `Rename ${id} to ${name}.`, approvalScope: `item:${id}` }),
        run: async ({ id, name }) => ok({ data: { id, name } }),
      },
    },
  }),
);

const entry = (id = "demo"): CapabilityRegistryEntry => ({
  appId: id,
  appName: id,
  appIcon: "ti ti-box",
  appDescription: `${id} app`,
  endpoint: `http://${id}:3000/api/_internal/capabilities/v1`,
  manifest: { ...structuredClone(compiled.manifest), appId: id },
});

const summary = (capability: CapabilityRegistryEntry): AppRegistryEntry => ({
  id: capability.appId,
  name: capability.appName,
  icon: capability.appIcon,
  description: `${capability.appName} app`,
  baseUrl: `http://${capability.appId}:3000`,
  invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
  routes: [],
  capabilities: {
    protocolVersion: capability.manifest.protocolVersion,
    manifestHash: capability.manifest.manifestHash,
  },
});

const authenticate: NonNullable<CapabilityRouteDependencies["authenticate"]> = async (c, next) => {
  c.set("actor", resourceAuthority.actor);
  c.set("accessSubject", resourceAuthority.accessSubject);
  c.set("credentialKind", resourceAuthority.credentialKind);
  c.set("credentialScopes", resourceAuthority.scopes);
  return next();
};

let signerKey: CryptoKey | undefined;
const withActiveSigner: typeof withActiveIdentitySigner = async (_purpose, callback) => {
  signerKey ??= (await generateKeyPair("RS256")).privateKey;
  return callback(
    {
      kid: "33333333-3333-4333-8333-333333333333",
      key: signerKey,
      signUntil: new Date(Date.now() + 60_000),
      issuer: "https://cloud.example.test",
    },
    sql,
  );
};

const resourceAuthority: RequestAuthority = {
  actor: {
    kind: "service_account",
    serviceAccount: {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Caller",
      owner: { kind: "resource", ref: { type: "cloud.app", id: "core" } },
      access: "own",
      managedBy: { appId: "core", for: null },
      status: "active",
      appId: "core",
      resourceType: "cloud.app",
      resourceId: "core",
      createdBy: null,
      createdAt: "2026-09-02T00:00:00.000Z",
    },
    delegatedUser: null,
    scopes: ["read", "write"],
    credentialId: "22222222-2222-4222-8222-222222222222",
  },
  accessSubject: { type: "service_account", serviceAccountId: "11111111-1111-4111-8111-111111111111" },
  credentialKind: "api_key",
  scopes: ["read", "write"],
};

const credentialAuthenticate: NonNullable<CapabilityRouteDependencies["authenticate"]> = async (c, next) => {
  c.set("actor", resourceAuthority.actor);
  c.set("accessSubject", resourceAuthority.accessSubject);
  c.set("credentialKind", resourceAuthority.credentialKind);
  c.set("credentialScopes", resourceAuthority.scopes);
  const token = auth.session.getToken(c);
  if (token === "session-token") {
    c.set("actor", { kind: "user", user: person });
    c.set("accessSubject", { type: "user", userId: person.id });
    c.set("credentialKind", "session");
    c.set("credentialScopes", []);
    return next();
  }
  c.set("credentialKind", "oauth");
  if (token === "read-token") {
    c.set("credentialScopes", ["read"]);
    c.set("oauthScopes", ["read"]);
    return next();
  }
  if (token === "write-token") {
    c.set("credentialScopes", ["write"]);
    c.set("oauthScopes", ["write"]);
    return next();
  }
  if (token === "admin-token") {
    c.set("credentialScopes", ["admin"]);
    c.set("oauthScopes", ["admin"]);
    return next();
  }
  return c.json({ message: "Authentication required" }, 401);
};

const getViewApp: NonNullable<CapabilityRouteDependencies["getApp"]> = async (id) => ({
  id,
  name: id,
  description: id,
  icon: "ti ti-apps",
  baseUrl: `http://${id}:3000`,
  invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
  routes: [`/app/${id}`],
});

const createCapabilityRoutes = (dependencies: CapabilityRouteDependencies = {}) =>
  buildCapabilityRoutes({ withActiveSigner, signInvocation: signInvocationToken, getApp: getViewApp, ...dependencies });
const dispatchCapability = (params: Parameters<typeof performDispatch>[0]) =>
  performDispatch({
    authority: resourceAuthority,
    ...params,
    dependencies: { withActiveSigner, signInvocation: signInvocationToken, getApp: getViewApp, ...params.dependencies },
  });

describe("capability API", () => {
  test("app-limited API keys retain their Query tier only in the named app", async () => {
    const provider = jest.fn(async () => Response.json({ data: { id: "one" } }));
    const routes = createCapabilityRoutes({
      authenticate: async (c, next) => {
        c.set("actor", resourceAuthority.actor);
        c.set("accessSubject", resourceAuthority.accessSubject);
        c.set("credentialKind", "api_key");
        c.set("credentialScopes", ["demo:read"]);
        return next();
      },
      getCapability: async (appId) => entry(appId),
      fetch: provider,
    });
    for (const [path, input, status] of [
      ["queries/demo/get", { id: "one" }, 200],
      ["actions/demo/rename", { id: "one", name: "Two" }, 403],
      ["queries/other/get", { id: "one" }, 403],
    ] as const) {
      const response = await routes.request(`/capabilities/v1/${path}`, {
        method: "POST",
        headers: { authorization: "Bearer app-limited", "content-type": "application/json" },
        body: JSON.stringify({ input }),
      });
      expect(response.status).toBe(status);
    }
    expect(provider).toHaveBeenCalledTimes(1);
  });

  test("reader routes stay inside their registered provider after URL normalization", async () => {
    const provider = entry();
    provider.manifest.types = provider.manifest.types.map((type) => ({ ...type, reader: "get" }));
    for (const rel of ["open", "frame"]) {
      for (const [href, status] of [
        ["/app/demo/items/one?mode=read", 200],
        ["/app/other/items/one", 502],
        ["/app/demolition/items/one", 502],
        ["/app/demo/../other/items/one", 502],
        ["/app/demo/%2e%2e/other/items/one", 502],
        ["https://outside.example/items/one", 502],
        ["//outside.example/items/one", 502],
      ] as const) {
        const response = await dispatchCapability({
          request: new Request("http://cloud.internal/api/capabilities/v1"),
          kind: "queries",
          origin: "assistant",
          appId: "demo",
          capabilityId: "get",
          input: { id: "one" },
          dependencies: {
            getCapability: async () => provider,
            fetch: async () => Response.json({ data: { id: "one" }, links: [{ rel, href }] }),
          },
        });
        expect(response.status).toBe(status);
        if (status === 502) expect(await response.json()).toMatchObject({ code: "INVALID_APP_RESPONSE" });
      }
    }
  });

  test("session origin guard rejects simple-body capability Actions before authentication, parsing or provider dispatch", async () => {
    const origin = "https://cloud.example.test";
    const authenticateSession = jest.fn(credentialAuthenticate);
    const getCapability = jest.fn(async () => entry());
    const fetchProvider = jest.fn(async () => Response.json({ data: { id: "one", name: "Two" } }));
    const routes = new Hono()
      .use(
        "*",
        sessionOriginGuard([], async () => origin),
      )
      .route("/api", createCapabilityRoutes({ authenticate: authenticateSession, getCapability, fetch: fetchProvider }));
    const path = "http://core.internal/api/capabilities/v1/actions/demo/rename";
    const input = { id: "one", name: "Two" };
    const json = JSON.stringify({ input });
    const rejectedOrigins: Record<string, string>[] = [
      { Origin: "https://sibling.example.test", "Sec-Fetch-Site": "same-site" },
      { Origin: "https://sibling.example.test" },
      { Origin: origin, "Sec-Fetch-Site": "same-site" },
      { Origin: "https://attacker.test", "Sec-Fetch-Site": "cross-site" },
      { Origin: "null" },
      {},
    ];
    for (const cookie of ["session_token", "pwa_session"]) {
      for (const contentType of [
        "text/plain",
        "application/x-www-form-urlencoded",
        "multipart/form-data",
        "application/json",
        "bodyless",
      ]) {
        for (const originHeaders of rejectedOrigins) {
          const headers = new Headers({ Cookie: `${cookie}=session-token`, ...originHeaders });
          const form = new FormData();
          form.set("input", JSON.stringify(input));
          const body =
            contentType === "bodyless"
              ? undefined
              : contentType === "multipart/form-data"
                ? form
                : contentType === "application/x-www-form-urlencoded"
                  ? new URLSearchParams({ input: JSON.stringify(input) })
                  : json;
          if (contentType !== "bodyless" && contentType !== "multipart/form-data") headers.set("Content-Type", contentType);
          const request = new Request(path, { method: "POST", headers, body });
          const response = await routes.fetch(request);
          expect(response.status).toBe(403);
          expect(await response.json()).toMatchObject({ code: "INVALID_ORIGIN" });
          expect(request.bodyUsed).toBe(false);
          expect(authenticateSession).not.toHaveBeenCalled();
          expect(getCapability).not.toHaveBeenCalled();
          expect(fetchProvider).not.toHaveBeenCalled();
        }
      }
    }
    // The route accepts JSON bytes in text/plain. The mandatory
    // Origin boundary, before this reader, prevents that from becoming CSRF.
    for (const cookie of ["session_token", "pwa_session"]) {
      const response = await routes.request(path, {
        method: "POST",
        headers: { Cookie: `${cookie}=session-token`, Origin: origin, "Sec-Fetch-Site": "same-origin", "Content-Type": "text/plain" },
        body: json,
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ data: input });
    }
    expect(authenticateSession).toHaveBeenCalledTimes(2);
    expect(fetchProvider).toHaveBeenCalledTimes(2);
  });

  test("event catalog uses full literal type IDs and includes authorized subscribers outside the page", async () => {
    const schema = z.strictObject({ id: z.uuid() });
    const publisher = {
      ...entry("alpha"),
      ...compileCapabilities(
        "alpha",
        defineCapabilities({
          protocolVersion: 3,
          types: { item: { title: "Item", description: "An item." } },
          events: {
            created: { version: 1, title: "Created", description: "An item was created.", subject: "item", schema, automation: false },
          },
        }),
      ),
    };
    const subscriber = {
      ...entry("zeta"),
      ...compileCapabilities(
        "zeta",
        defineCapabilities({
          protocolVersion: 3,
          subscribes: { "alpha.created": { version: 1, schema, run: async () => {} } },
        }),
      ),
    };
    const hidden = { ...subscriber, appId: "hidden", manifest: { ...subscriber.manifest, appId: "hidden" } };
    const apps = [publisher, subscriber, hidden];
    const lookups: string[] = [];
    const result = CapabilityCatalogSchema.parse(
      await loadCapabilityCatalogPage(
        { limit: 1 },
        {
          listApps: async () =>
            apps.map((app) => ({
              ...summary(app),
              ...(app.appId === "hidden" ? { access: { kind: "roles" as const, roles: ["admin"] } } : {}),
            })),
          eventSubscriptions: async () => [
            {
              appId: "zeta",
              subscriptionId: "zeta:alpha.created@1",
              eventType: "alpha.created",
              version: 1,
              state: "blocked",
              reason: "event_not_declared",
              firstSeenAt: "2000-01-01T00:00:00.000Z",
            },
            {
              appId: "hidden",
              subscriptionId: "hidden:alpha.created@1",
              eventType: "alpha.created",
              version: 1,
              state: "active",
              reason: null,
              firstSeenAt: "2000-01-01T00:00:00.000Z",
            },
          ],
          getCapability: async (id) => {
            lookups.push(id);
            return apps.find((app) => app.appId === id) ?? null;
          },
        },
        "en",
        resourceAuthority,
      ),
    );
    expect(result.apps).toHaveLength(1);
    expect(result.apps[0]?.events).toEqual([
      {
        type: "alpha.created",
        version: 1,
        title: "Created",
        description: "An item was created.",
        subject: "alpha.item",
        place: null,
        automation: false,
        dataSchema: publisher.manifest.events![0]!.dataSchema,
        subscribers: [
          {
            appId: "zeta",
            subscriptionId: "zeta:alpha.created@1",
            state: "blocked",
            reason: "event_not_declared",
            firstSeenAt: "2000-01-01T00:00:00.000Z",
          },
        ],
      },
    ]);
    expect(lookups).toEqual(["alpha"]);
    expect(result.page).toEqual({ hasMore: true, nextCursor: "alpha" });
  });

  test("paginates the live catalog deterministically", async () => {
    const apps = [entry("zeta"), entry("alpha"), entry("middle")];
    const byId = new Map(apps.map((app) => [app.appId, app]));
    const routes = createCapabilityRoutes({
      listApps: async () => apps.map(summary),
      getCapability: async (appId) => byId.get(appId) ?? null,
      authenticate,
    });

    const first = await routes.request("/capabilities/v1/catalog?limit=2");
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      apps: [{ appId: "alpha" }, { appId: "middle" }],
      page: { hasMore: true, nextCursor: "middle" },
    });

    const second = await routes.request("/capabilities/v1/catalog?limit=2&cursor=middle");
    expect(await second.json()).toMatchObject({ apps: [{ appId: "zeta" }], page: { hasMore: false } });
  });

  test("projects localized app presentation into the capability catalog", async () => {
    const capability = entry();
    const app = {
      ...summary(capability),
      presentation: { baseLocale: "en", translations: { de: { name: "Demo-App", description: "Deutsche Beschreibung" } } },
    };
    const catalog = await loadCapabilityCatalogPage(
      { limit: 10 },
      { listApps: async () => [app], getCapability: async () => capability },
      "de-CH",
    );
    expect(catalog.apps[0]).toMatchObject({ appName: "Demo-App", appDescription: "Deutsche Beschreibung" });
  });

  test("projects de-CH capability presentation without changing stable IDs or schema hashes", async () => {
    const capability = {
      ...entry(),
      presentation: {
        baseLocale: "en",
        translations: {
          de: {
            types: { item: { title: "Element" } },
            queries: { get: { title: "Element lesen", input: { id: "Stabile Element-ID." } } },
          },
        },
      },
    } satisfies CapabilityRegistryEntry;
    const catalog = await loadCapabilityCatalogPage(
      { limit: 10 },
      { listApps: async () => [summary(capability)], getCapability: async () => capability },
      "de-CH",
    );
    const manifest = catalog.apps[0]?.manifest;
    expect(manifest?.types[0]).toMatchObject({ localId: "item", title: "Element" });
    expect(manifest?.queries[0]).toMatchObject({
      localId: "get",
      title: "Element lesen",
      schemaHash: compiled.manifest.queries[0]?.schemaHash,
    });
    expect(manifest?.queries[0]?.inputSchema).toMatchObject({ properties: { id: { description: "Stabile Element-ID." } } });
  });

  test("serves a manifest that a newer app registered and refuses the entries it left out", async () => {
    const { manifest, presentation } = futureLibrary();
    const app: AppRegistryEntry = {
      id: "library",
      name: "Library",
      icon: "ti ti-books",
      description: "Books",
      baseUrl: "http://library:3000",
      invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
      routes: [],
      capabilities: { protocolVersion: 3, manifestHash: manifest.manifestHash },
    };
    const capability = resolveLiveCapabilityRegistryEntry("capabilities/library", { appId: "library", manifest, presentation }, app);
    let requested = false;
    const routes = createCapabilityRoutes({
      listApps: async () => [app],
      getCapability: async () => capability,
      authenticate,
      fetch: async () => {
        requested = true;
        return Response.json({ data: { id: "one" } });
      },
    });

    const catalog = CapabilityCatalogSchema.parse(await (await routes.request("/capabilities/v1/catalog")).json());
    expect(catalog.apps.map((entry) => entry.manifest.queries.map((query) => query.localId))).toEqual([["book.read"]]);
    expect(catalog.apps[0]?.manifest.manifestHash).toBe(manifest.manifestHash);
    expect(catalog.apps[0]?.manifest).not.toHaveProperty("calendarSource");

    const leftOut = await routes.request("/capabilities/v1/actions/library/book.archive", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "attempt-1" },
      body: JSON.stringify({ input: { id: "one" } }),
    });
    expect(leftOut.status).toBe(404);
    expect(requested).toBe(false);
  });

  test("returns a structured error for an unavailable app", async () => {
    const routes = createCapabilityRoutes({ getCapability: async () => null, authenticate });
    const response = await routes.request("/capabilities/v1/queries/missing/get", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { id: "one" } }),
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "APP_UNAVAILABLE", message: "App missing is not currently available" });
  });

  test("localizes framework errors without changing their stable code", async () => {
    const routes = createCapabilityRoutes({ getCapability: async () => null, authenticate });
    const response = await routes.request("/capabilities/v1/queries/missing/get", {
      method: "POST",
      headers: { "content-type": "application/json", "x-cloud-locale": "de-CH" },
      body: JSON.stringify({ input: { id: "one" } }),
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "APP_UNAVAILABLE", message: "App missing ist derzeit nicht verfügbar" });
  });

  test("returns structured registry failures for dispatch and catalog", async () => {
    const routes = createCapabilityRoutes({
      listApps: async () => {
        throw new Error("registry offline");
      },
      getCapability: async () => {
        throw new Error("registry offline");
      },
      authenticate,
    });
    const invocation = await routes.request("/capabilities/v1/queries/demo/get", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { id: "one" } }),
    });
    expect(invocation.status).toBe(503);
    expect(await invocation.json()).toMatchObject({ code: "APP_UNAVAILABLE" });

    const catalog = await routes.request("/capabilities/v1/catalog");
    expect(catalog.status).toBe(503);
    expect(await catalog.json()).toMatchObject({ code: "APP_UNAVAILABLE" });
  });

  test("forwards only caller credentials and protocol headers", async () => {
    let forwarded: Headers | undefined;
    const routes = createCapabilityRoutes({
      getCapability: async () => entry(),
      authenticate,
      fetch: async (_input, init) => {
        forwarded = new Headers(init?.headers);
        return Response.json({ data: { id: "one" } });
      },
    });
    const response = await routes.request("/capabilities/v1/queries/demo/get", {
      method: "POST",
      headers: {
        authorization: "Bearer secret",
        cookie: "session=ignored",
        "content-type": "application/json",
        traceparent: "00-11111111111111111111111111111111-2222222222222222-01",
        tracestate: "cloud=test",
        "x-request-id": "request-123",
        "x-cloud-actor": "forged",
      },
      body: JSON.stringify({ input: { id: "one" } }),
    });
    expect(response.status).toBe(200);
    expect(forwarded?.get("authorization")).toStartWith("Bearer ey");
    expect(forwarded?.get("authorization")).not.toContain("secret");
    expect(forwarded?.get("cookie")).toBeNull();
    expect(forwarded?.get("x-cloud-actor")).toBeNull();
    expect(forwarded?.get("idempotency-key")).toBeNull();
    expect(forwarded?.get("traceparent")).toBe("00-11111111111111111111111111111111-2222222222222222-01");
    expect(forwarded?.get("tracestate")).toBe("cloud=test");
    expect(forwarded?.get("x-request-id")).toBe("request-123");
    expect(forwarded?.get("x-cloud-capability-schema-hash")).toBe(compiled.manifest.queries[0]?.schemaHash);
  });

  test("names the view level of the caller, and Core's own where Core draws the answer", async () => {
    const sent = async (level: string | undefined) => {
      let forwarded: Headers | undefined;
      const routes = createCapabilityRoutes({
        getCapability: async () => entry(),
        authenticate,
        fetch: async (_input, init) => {
          forwarded = new Headers(init?.headers);
          return Response.json({ data: { id: "one" } });
        },
      });
      const response = await routes.request("/capabilities/v1/queries/demo/get", {
        method: "POST",
        headers: { "content-type": "application/json", ...(level === undefined ? {} : { "x-cloud-view-level": level }) },
        body: JSON.stringify({ input: { id: "one" } }),
      });
      expect(response.status).toBe(200);
      return forwarded?.get("x-cloud-view-level");
    };
    // a caller from a release without the header reads the blocks of level 1; nobody gets more than this Core knows
    expect(await sent(undefined)).toBe("1");
    expect(await sent("nonsense")).toBe("1");
    expect(await sent("0")).toBe("1");
    expect(await sent("2")).toBe("2");
    expect(await sent("99")).toBe("3");
  });

  test("exchanges the source credential for one exact target invocation in jwt mode", async () => {
    let forwarded: Headers | undefined;
    let signed: Parameters<typeof signInvocationToken>[0] | null = null;
    let guardCalls = 0;
    {
      const response = await dispatchCapability({
        request: new Request("http://cloud.internal/api/capabilities/v1", {
          headers: {
            authorization: "Bearer cld_source-secret",
            cookie: "session_token=source-session",
            "x-request-id": "request-123",
          },
        }),
        kind: "queries",
        origin: "http" as const,
        appId: "demo",
        capabilityId: "get",
        input: { id: "one" },
        authority: resourceAuthority,
        dependencies: {
          getCapability: async () => entry(),
          withActiveSigner: async (purpose, callback, options) => {
            guardCalls += 1;
            return withActiveSigner(purpose, callback, options);
          },
          signInvocation: async (params) => {
            signed = params;
            const iat = 100;
            return {
              token: "target-invocation",
              kid: "33333333-3333-4333-8333-333333333333",
              claims: {
                ...params.authority,
                iss: "https://cloud.example",
                aud: `app:${params.targetAppId}`,
                token_use: "invocation",
                act: { sub: `app:${params.callingAppId}` },
                op: params.operation,
                schema_hash: params.schemaHash,
                ver: 2,
                ...(params.requestId ? { request_id: params.requestId } : {}),
                jti: "44444444-4444-4444-8444-444444444444",
                iat,
                nbf: iat,
                exp: iat + 30,
              },
            };
          },
          fetch: async (_input, init) => {
            forwarded = new Headers(init?.headers);
            return Response.json({ data: { id: "one" } });
          },
        },
      });

      expect(response.status).toBe(200);
      expect(guardCalls).toBe(1);
      expect(signed).toMatchObject({
        targetAppId: "demo",
        callingAppId: "core",
        operation: "capability.query:get",
        schemaHash: compiled.manifest.queries[0]?.schemaHash,
      });
      expect(forwarded?.get("authorization")).toBe("Bearer target-invocation");
      expect(forwarded?.get("cookie")).toBeNull();
      expect(forwarded?.get("authorization")).not.toContain("cld_source-secret");
    }
  });

  test("bounds invocation signing inside the capability deadline", async () => {
    let fetched = false;
    {
      const response = await dispatchCapability({
        request: new Request("http://cloud.internal/api/capabilities/v1"),
        kind: "queries",
        origin: "http" as const,
        appId: "demo",
        capabilityId: "get",
        input: { id: "one" },
        authority: resourceAuthority,
        dependencies: {
          getCapability: async () => entry(),
          queryTimeoutMs: 5,
          withActiveSigner,
          signInvocation: () => new Promise(() => undefined),
          fetch: async () => {
            fetched = true;
            return Response.json({ data: { id: "one" } });
          },
        },
      });

      expect(response.status).toBe(504);
      expect(fetched).toBeFalse();
      expect(await response.json()).toMatchObject({ code: "DEADLINE_EXCEEDED", details: { retrySafe: true } });
    }
  });

  test("replaces malformed optional request IDs with a generated correlation id", async () => {
    {
      for (const requestId of ["contains spaces", "non-ascii-é", "x".repeat(201)]) {
        let forwarded: Headers | undefined;
        const response = await dispatchCapability({
          request: new Request("http://cloud.internal/api/capabilities/v1", { headers: { "x-request-id": requestId } }),
          kind: "queries",
          origin: "http" as const,
          appId: "demo",
          capabilityId: "get",
          input: { id: "one" },
          authority: resourceAuthority,
          dependencies: {
            getCapability: async () => entry(),
            withActiveSigner,
            fetch: async (_input, init) => {
              forwarded = new Headers(init?.headers);
              return Response.json({ data: { id: "one" } });
            },
          },
        });
        expect(response.status).toBe(200);
        expect(forwarded?.get("x-request-id")).not.toBe(requestId);
        expect(forwarded?.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
        expect(forwarded?.get("authorization")).toStartWith("Bearer ey");
      }
    }
  });

  test("does not let an app workload credential bypass mandates through ordinary capability routes", async () => {
    const routes = createCapabilityRoutes({
      authenticate: async (c, next) => {
        c.set("credentialKind", "api_key");
        c.set("credentialScopes", ["identity:invoke"]);
        c.set("actor", resourceAuthority.actor);
        c.set("accessSubject", resourceAuthority.accessSubject);
        return next();
      },
      getCapability: async () => entry(),
    });
    const response = await routes.request("/capabilities/v1/queries/demo/get", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { id: "one" } }),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "FORBIDDEN" });
  });

  test("folds the caller's locale preference into one metadata header", async () => {
    let forwarded: Headers | undefined;
    const routes = createCapabilityRoutes({
      getCapability: async () => entry(),
      authenticate,
      fetch: async (_input, init) => {
        forwarded = new Headers(init?.headers);
        return Response.json({ data: { id: "one" } });
      },
    });
    const invoke = (headers: Record<string, string>) =>
      routes.request("/capabilities/v1/queries/demo/get", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ input: { id: "one" } }),
      });

    expect((await invoke({ "accept-language": "en;q=0.5, de-CH" })).status).toBe(200);
    expect(forwarded?.get("x-cloud-locale")).toBe("de-CH");
    expect(forwarded?.get("accept-language")).toBeNull();

    expect((await invoke({ cookie: "cloud.locale=fr; session_token=session-value", "accept-language": "de" })).status).toBe(200);
    expect(forwarded?.get("x-cloud-locale")).toBe("fr");

    expect((await invoke({})).status).toBe(200);
    expect(forwarded?.get("x-cloud-locale")).toBeNull();
  });

  test("transports widget size only from Core dispatch metadata, never a caller header", async () => {
    let forwarded: Headers | undefined;
    const dependencies: CapabilityRouteDependencies = {
      getCapability: async () => entry(),
      authenticate,
      fetch: async (_input, init) => {
        forwarded = new Headers(init?.headers);
        return Response.json({ data: { id: "one" } });
      },
    };
    const response = await dispatchCapability({
      request: new Request("http://core/capabilities/v1", { headers: { "x-cloud-widget-size": "large" } }),
      kind: "queries",
      origin: "http",
      appId: "demo",
      capabilityId: "get",
      input: { id: "one" },
      widget: { size: "small" },
      dependencies,
    });
    expect(response.status).toBe(200);
    expect(forwarded?.get("x-cloud-widget-size")).toBe("small");
    const publicResponse = await createCapabilityRoutes(dependencies).request("/capabilities/v1/queries/demo/get", {
      method: "POST",
      headers: { "content-type": "application/json", "x-cloud-widget-size": "large" },
      body: JSON.stringify({ input: { id: "one" } }),
    });
    expect(publicResponse.status).toBe(200);
    expect(forwarded?.get("x-cloud-widget-size")).toBeNull();
  });

  test("prefers an explicit bearer over a session cookie and enforces its OAuth scope", async () => {
    let requested = false;
    const routes = createCapabilityRoutes({
      getCapability: async () => entry(),
      authenticate: credentialAuthenticate,
      fetch: async (input) => {
        requested = true;
        return String(input).endsWith("/review")
          ? Response.json({ message: "Rename one to Two.", approvalScope: "item:one" })
          : Response.json({ data: { id: "one", name: "Two" } });
      },
    });
    const headers = {
      authorization: "Bearer read-token",
      cookie: "other=private; session_token=session-token",
      "content-type": "application/json",
    };

    const action = await routes.request("/capabilities/v1/actions/demo/rename", {
      method: "POST",
      headers,
      body: JSON.stringify({ input: { id: "one", name: "Two" } }),
    });
    expect(action.status).toBe(403);
    expect(await action.json()).toEqual({ code: "FORBIDDEN", message: "OAuth scope write or admin is required" });
    expect(requested).toBeFalse();

    const review = await routes.request("/capabilities/v1/actions/demo/rename/review", {
      method: "POST",
      headers,
      body: JSON.stringify({ input: { id: "one", name: "Two" } }),
    });
    expect(review.status).toBe(200);
    expect(requested).toBeTrue();
  });

  test("does not fall back to a valid session cookie when an explicit bearer is invalid", async () => {
    const routes = createCapabilityRoutes({ authenticate: credentialAuthenticate });
    for (const authorization of ["Bearer invalid-token", "Bearer"]) {
      const response = await routes.request("/capabilities/v1/catalog", {
        headers: { authorization, cookie: "session_token=session-token" },
      });
      expect(response.status).toBe(401);
    }
  });

  test("enforces read and write OAuth scopes while leaving sessions and admin tokens unrestricted", async () => {
    const routes = createCapabilityRoutes({
      listApps: async () => [],
      getCapability: async () => entry(),
      authenticate: credentialAuthenticate,
      fetch: async (input) =>
        String(input).includes("/actions/") ? Response.json({ data: { id: "one", name: "Two" } }) : Response.json({ data: { id: "one" } }),
    });
    const request = (path: string, token: string, input?: unknown) =>
      routes.request(path, {
        method: input === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(input === undefined ? {} : { body: JSON.stringify({ input }) }),
      });

    expect((await request("/capabilities/v1/catalog", "read-token")).status).toBe(200);
    expect((await request("/capabilities/v1/queries/demo/get", "read-token", { id: "one" })).status).toBe(200);
    expect((await request("/capabilities/v1/actions/demo/rename", "read-token", { id: "one", name: "Two" })).status).toBe(403);
    expect((await request("/capabilities/v1/catalog", "write-token")).status).toBe(403);
    expect((await request("/capabilities/v1/actions/demo/rename/review", "write-token", { id: "one", name: "Two" })).status).toBe(403);
    expect((await request("/capabilities/v1/actions/demo/rename", "write-token", { id: "one", name: "Two" })).status).toBe(200);
    expect((await request("/capabilities/v1/catalog", "admin-token")).status).toBe(200);

    const sessionAction = await routes.request("/capabilities/v1/actions/demo/rename", {
      method: "POST",
      headers: { cookie: "session_token=session-token", "content-type": "application/json" },
      body: JSON.stringify({ input: { id: "one", name: "Two" } }),
    });
    expect(sessionAction.status).toBe(200);
  });

  test("enforces the declared Action idempotency policy before dispatch", async () => {
    let requested = false;
    const routes = createCapabilityRoutes({
      getCapability: async () => entry(),
      authenticate,
      fetch: async () => {
        requested = true;
        return Response.json({ data: { id: "one", name: "Two" } });
      },
    });
    const rejected = await routes.request("/capabilities/v1/actions/demo/rename", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "attempt-1" },
      body: JSON.stringify({ input: { id: "one", name: "Two" } }),
    });
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ code: "IDEMPOTENCY_KEY_NOT_ALLOWED" });
    expect(requested).toBeFalse();

    const requiredEntry = entry();
    requiredEntry.manifest.actions[0] = { ...requiredEntry.manifest.actions[0]!, idempotency: "required" };
    const requiredRoutes = createCapabilityRoutes({ getCapability: async () => requiredEntry, authenticate });
    const missing = await requiredRoutes.request("/capabilities/v1/actions/demo/rename", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { id: "one", name: "Two" } }),
    });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ code: "IDEMPOTENCY_KEY_REQUIRED" });
  });

  test("marks a lost non-idempotent Action response as outcome unknown", async () => {
    const routes = createCapabilityRoutes({
      getCapability: async () => entry(),
      authenticate,
      fetch: async () => {
        throw new Error("connection reset");
      },
    });
    const response = await routes.request("/capabilities/v1/actions/demo/rename", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { id: "one", name: "Two" } }),
    });
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: "ACTION_OUTCOME_UNKNOWN", details: { retrySafe: false } });
  });

  test("marks unreadable and invalid non-idempotent Action responses as outcome unknown", async () => {
    const responses = [
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"data":'));
              controller.error(new Error("connection reset"));
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      () => Response.json({ data: { id: 42, name: "Two" } }),
      () => Response.json({ data: { id: "one", name: "x".repeat(300 * 1024) } }),
    ];

    for (const appResponse of responses) {
      const routes = createCapabilityRoutes({ getCapability: async () => entry(), authenticate, fetch: async () => appResponse() });
      const response = await routes.request("/capabilities/v1/actions/demo/rename", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: { id: "one", name: "Two" } }),
      });
      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({ code: "ACTION_OUTCOME_UNKNOWN", details: { retrySafe: false } });
    }
  });

  test("preserves valid provider errors for non-idempotent Actions", async () => {
    const routes = createCapabilityRoutes({
      getCapability: async () => entry(),
      authenticate,
      fetch: async () => Response.json({ code: "CONFLICT", message: "Name already exists" }, { status: 409 }),
    });
    const response = await routes.request("/capabilities/v1/actions/demo/rename", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { id: "one", name: "Two" } }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ code: "CONFLICT", message: "Name already exists" });
  });

  test("marks a cancelled in-flight non-idempotent Action as outcome unknown", async () => {
    const controller = new AbortController();
    const responsePromise = dispatchCapability({
      request: new Request("http://cloud.internal/api/capabilities/v1", { signal: controller.signal }),
      kind: "actions",
      origin: "http" as const,
      appId: "demo",
      capabilityId: "rename",
      input: { id: "one", name: "Two" },
      dependencies: {
        getCapability: async () => entry(),
        fetch: async (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
            controller.abort();
          }),
      },
    });

    const response = await responsePromise;
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: "ACTION_OUTCOME_UNKNOWN", details: { retrySafe: false } });
  });

  test("distinguishes a retry-safe Query deadline from app unavailability", async () => {
    const routes = createCapabilityRoutes({
      getCapability: async () => entry(),
      authenticate,
      queryTimeoutMs: 1,
      fetch: async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        }),
    });
    const response = await routes.request("/capabilities/v1/queries/demo/get", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { id: "one" } }),
    });
    expect(response.status).toBe(504);
    expect(await response.json()).toMatchObject({ code: "DEADLINE_EXCEEDED", details: { retrySafe: true } });
  });

  test("rejects oversized app responses with the shared public limit", async () => {
    const routes = createCapabilityRoutes({
      getCapability: async () => entry(),
      authenticate,
      fetch: async () => Response.json({ data: { id: "x".repeat(300 * 1024) } }),
    });
    const response = await routes.request("/capabilities/v1/queries/demo/get", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { id: "one" } }),
    });
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: "RESPONSE_TOO_LARGE" });
  });

  test("rejects input outside the live registered schema before calling the app", async () => {
    let requested = false;
    const routes = createCapabilityRoutes({
      getCapability: async () => entry(),
      authenticate,
      fetch: async () => {
        requested = true;
        return Response.json({ data: { id: "one" } });
      },
    });
    const response = await routes.request("/capabilities/v1/queries/demo/get", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { id: 42 } }),
    });

    expect(response.status).toBe(400);
    expect(requested).toBe(false);
    expect(await response.json()).toMatchObject({ code: "VALIDATION_FAILED" });
  });

  test("rejects oversized direct-dispatch input before calling the app", async () => {
    let requested = false;
    const response = await dispatchCapability({
      request: new Request("http://cloud.internal/api/capabilities/v1"),
      kind: "queries",
      origin: "http" as const,
      appId: "demo",
      capabilityId: "get",
      input: { id: "x".repeat(300 * 1024) },
      dependencies: {
        getCapability: async () => entry(),
        fetch: async () => {
          requested = true;
          return Response.json({ data: { id: "one" } });
        },
      },
    });
    expect(response.status).toBe(400);
    expect(requested).toBe(false);
    expect(await response.json()).toMatchObject({ code: "VALIDATION_FAILED" });
  });

  test("registered Unicode patterns accept ordinary names and reject hidden controls on input and output", async () => {
    const title = z.string().regex(/^[^<>\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u);
    const capability = entry();
    capability.manifest = JSON.parse(
      JSON.stringify(
        compileCapabilities(
          "demo",
          defineCapabilities({
            protocolVersion: 3,
            queries: {
              get: {
                title: "Get named item",
                description: "Return one named item.",
                input: z.object({ id: title.describe("Name to read.") }).strict(),
                data: z.object({ id: title }).strict(),
                openWorld: false,
                run: async ({ id }) => ok({ data: { id } }),
              },
            },
          }),
        ).manifest,
      ),
    );
    let resultTitle = "Case report 😀";
    let calls = 0;
    const routes = createCapabilityRoutes({
      getCapability: async () => capability,
      authenticate,
      fetch: async () => {
        calls++;
        return Response.json({ data: { id: resultTitle } });
      },
    });
    const read = (id: string) =>
      routes.request("/capabilities/v1/queries/demo/get", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: { id } }),
      });
    const valid = await read("Café report 😀");
    expect(valid.status).toBe(200);
    expect(await valid.json()).toMatchObject({ data: { id: resultTitle } });
    const badInput = await read("Report\u202ename");
    expect(badInput.status).toBe(400);
    expect(calls).toBe(1);
    resultTitle = "Report\u{e0020}name";
    const badOutput = await read("Report");
    expect(badOutput.status).toBe(502);
    expect(await badOutput.json()).toMatchObject({ code: "INVALID_APP_RESPONSE" });
  });

  test("rejects a successful app response outside the registered result schema", async () => {
    const routes = createCapabilityRoutes({
      getCapability: async () => entry(),
      authenticate,
      fetch: async () => Response.json({ data: { id: 42 } }),
    });
    const response = await routes.request("/capabilities/v1/queries/demo/get", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { id: "one" } }),
    });

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: "INVALID_APP_RESPONSE" });
  });

  test("result views are bound and checked against the responding app before returning the raw envelope", async () => {
    const cases = [
      { valid: true, blocks: [{ kind: "Text", text: "Read item" }] },
      { valid: true, blocks: [{ kind: "Table", title: "Item", rows: [{ id: "one" }], columns: [{ path: ["id"], label: "ID" }] }] },
      { valid: true, blocks: [{ kind: "Image", src: "/api/demo/images/one", alt: "Item" }] },
      { valid: false, blocks: [{ kind: "Image", src: "/api/other/images/one", alt: "Item" }] },
      { valid: false, blocks: [{ kind: "Link", label: "Open", href: "javascript:alert(1)" }] },
      {
        valid: false,
        blocks: [{ kind: "Form", title: "Save", action: "/save", fields: [{ name: "x", label: "X", type: "text" }], submit: "Save" }],
      },
      {
        valid: false,
        blocks: [{ kind: "Table", title: "Missing", rows: { from: ["missing"] }, columns: [{ path: ["id"], label: "ID" }] }],
      },
      {
        valid: false,
        blocks: [
          {
            kind: "Choice",
            id: "pick",
            title: "Pick",
            mode: "one",
            options: [{ id: "one", title: "One" }],
            option: { id: ["id"], title: ["title"] },
            submit: "Go",
            then: { query: "demo.query.missing", field: "id", input: {} },
          },
        ],
      },
      {
        valid: true,
        blocks: [
          {
            kind: "Choice",
            id: "pick",
            title: "Pick",
            mode: "one",
            options: [{ id: "one", title: "One" }],
            option: { id: ["id"], title: ["title"] },
            submit: "Go",
            then: { query: "demo.query.get", field: "id", input: {} },
          },
        ],
      },
    ];
    for (const fixture of cases) {
      const body = { data: { id: "one" }, view: { version: 1, blocks: fixture.blocks } };
      const routes = createCapabilityRoutes({
        getCapability: async () => entry(),
        getApp: async () => ({ ...summary(entry()), routes: ["/api/demo", "/app/demo"] }),
        authenticate,
        fetch: async () => Response.json(body),
      });
      const response = await routes.request("/capabilities/v1/queries/demo/get", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: { id: "one" } }),
      });
      expect(response.status).toBe(fixture.valid ? 200 : 502);
      if (fixture.valid) expect(await response.json()).toEqual(body);
      else expect(await response.json()).toMatchObject({ code: "INVALID_APP_RESPONSE" });
    }
  });

  test("until 0.86, an older app's presentation table becomes a view or is dropped, with one warning per capability", async () => {
    const link = z.object({ href: z.string(), title: z.string() }).strict();
    const row = z.object({ name: z.string(), stock: z.string(), links: z.array(link).optional() }).strict();
    const listing = compileCapabilities(
      "stock",
      defineCapabilities({
        protocolVersion: 3,
        types: { item: { title: "Item", description: "One stock item." } },
        queries: {
          list: {
            title: "List stock",
            description: "List stock items.",
            input: z.object({}).strict(),
            data: z.object({ items: z.array(row) }).strict(),
            openWorld: false,
            run: async () => ok({ data: { items: [] } }),
          },
        },
      }),
    );
    const stock: CapabilityRegistryEntry = { ...entry("stock"), manifest: listing.manifest };
    const data = { items: [{ name: "Cable", stock: "42.0000" }] };
    const table = {
      kind: "table",
      rowsPath: ["items"],
      columns: [
        { path: ["name"], label: "Item" },
        { path: ["stock"], label: "Stock", format: "number" },
      ],
    };
    const columns = [
      { path: ["c0"], label: "Item" },
      { path: ["c1"], label: "Stock", type: "number" },
    ];
    const call = (
      result: unknown,
      getApp: CapabilityRouteDependencies["getApp"] = async () => ({ ...summary(stock), routes: ["/app/stock"] }),
      origin: "assistant" | "http" = "assistant",
    ) =>
      dispatchCapability({
        request: new Request("http://cloud.internal/api/capabilities/v1"),
        kind: "queries",
        origin,
        appId: "stock",
        capabilityId: "list",
        input: {},
        dependencies: { getCapability: async () => stock, getApp, fetch: async () => Response.json(result) },
      });
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      // The table Cloud shows for stored results, titled with the capability.
      const mapped = await call({ data, summary: "1 item", presentation: table });
      expect(mapped.status).toBe(200);
      expect(await mapped.json()).toEqual({
        data,
        summary: "1 item",
        view: { version: 1, blocks: [{ kind: "Table", title: "List stock", columns, rows: [{ c0: "Cable", c1: "42.0000" }] }] },
      });
      const linked = { items: [{ ...data.items[0], links: [{ href: "/app/stock/items/1", title: "Open" }] }] };
      const withLinks = await call({ data: linked, presentation: { ...table, rowLinksPath: ["links"] } });
      expect(withLinks.status).toBe(200);
      expect(await withLinks.json()).toMatchObject({
        view: { blocks: [{ rows: [{ c0: "Cable", c1: "42.0000", href: "/app/stock/items/1" }], rowHref: ["href"] }] },
      });

      // An existing view wins; a table without rows, an unknown kind, a foreign row link, or an app registration
      // Core cannot read loses only the hint, never the result.
      const view = { version: 1, blocks: [{ kind: "Text", text: "Stock" }] };
      const foreign = { items: [{ ...data.items[0], links: [{ href: "/app/other/1", title: "Open" }] }] };
      for (const [result, expected, getApp] of [
        [{ data, view, presentation: table }, { data, view }, undefined],
        [{ data, presentation: { ...table, rowsPath: ["missing"] } }, { data }, undefined],
        [{ data, presentation: { kind: "chart" } }, { data }, undefined],
        [{ data: foreign, presentation: { ...table, rowLinksPath: ["links"] } }, { data: foreign }, undefined],
        [{ data, presentation: table }, { data }, async () => Promise.reject(new Error("registry down"))],
      ] as const) {
        const dropped = await call(result, getApp);
        expect(dropped.status).toBe(200);
        expect(await dropped.json()).toEqual(expected);
      }
      // A caller that reads results with its own SDK may predate `view`, so it gets the result without the table.
      const sdkCaller = await call({ data, presentation: table }, undefined, "http");
      expect(sdkCaller.status).toBe(200);
      expect(await sdkCaller.json()).toEqual({ data });
      // Every other unknown field still fails the strict result check.
      const unknown = await call({ data, presentation: table, layout: "grid" });
      expect(unknown.status).toBe(502);
      expect(await unknown.json()).toMatchObject({ code: "INVALID_APP_RESPONSE" });

      const warnings = warn.mock.calls.filter((args) => args[1] === "Capability result uses the deprecated presentation field");
      expect(warnings).toEqual([
        [
          "[capabilities]",
          "Capability result uses the deprecated presentation field",
          { appId: "stock", kind: "queries", capabilityId: "list", outcome: "mapped", removedIn: "0.86" },
        ],
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test("an app names only its own objects: Cloud drops the titles it wrote for other apps' objects before anyone reads them", async () => {
    const table = {
      kind: "Table",
      title: "Related",
      columns: [{ path: ["ref"], label: "Object", type: "ref" }],
      rows: [
        { ref: { type: "demo.item", id: "1", title: "Own item" } },
        { ref: { type: "mail.message", id: "m1", title: "Kündigung Müller" } },
      ],
    };
    const routes = createCapabilityRoutes({
      getCapability: async () => entry(),
      getApp: async () => ({ ...summary(entry()), routes: ["/api/demo", "/app/demo"] }),
      authenticate,
      fetch: async () => Response.json({ data: { id: "one" }, view: { version: 1, blocks: [table] } }),
    });
    const response = await routes.request("/capabilities/v1/queries/demo/get", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { id: "one" } }),
    });
    expect(response.status).toBe(200);
    expect((await response.json()).view.blocks[0].rows).toEqual([
      { ref: { type: "demo.item", id: "1", title: "Own item" } },
      { ref: { type: "mail.message", id: "m1" } },
    ]);
  });

  test("preserves structured throttling errors from the owning app", async () => {
    const routes = createCapabilityRoutes({
      getCapability: async () => entry(),
      authenticate,
      fetch: async () => Response.json({ code: "RATE_LIMITED", message: "Retry later", details: { retryAfter: 7 } }, { status: 429 }),
    });
    const response = await routes.request("/capabilities/v1/queries/demo/get", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { id: "one" } }),
    });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("7");
    expect(await response.json()).toEqual({ code: "RATE_LIMITED", message: "Retry later", details: { retryAfter: 7 } });
  });

  test.each([0, -1, 1.5, "7", Number.MAX_SAFE_INTEGER + 1])("throttling omits invalid Retry-After %p", async (retryAfter) => {
    const routes = createCapabilityRoutes({
      getCapability: async () => entry(),
      authenticate,
      fetch: async () => Response.json({ code: "RATE_LIMITED", message: "Retry later", details: { retryAfter } }, { status: 429 }),
    });
    const response = await routes.request("/capabilities/v1/queries/demo/get", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { id: "one" } }),
    });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBeNull();
  });

  test("dispatches only advertised Action reviews through the read-only review route", async () => {
    let requestedUrl = "";
    const routes = createCapabilityRoutes({
      getCapability: async () => entry(),
      authenticate,
      fetch: async (input) => {
        requestedUrl = String(input);
        return Response.json({ message: "Rename one to Two.", approvalScope: "item:one" });
      },
    });
    const response = await routes.request("/capabilities/v1/actions/demo/rename/review", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { id: "one", name: "Two" } }),
    });

    expect(response.status).toBe(200);
    expect(requestedUrl).toBe("http://demo:3000/api/_internal/capabilities/v1/actions/rename/review");
    expect(await response.json()).toEqual({ message: "Rename one to Two.", approvalScope: "item:one" });
  });

  test("an approval shows only the app's own object titles: Cloud drops those it wrote for other apps' objects", async () => {
    const compiled = compileReviewFixture();
    const capability = { ...entry(), manifest: compiled.manifest, presentation: compiled.presentation };
    const table = {
      kind: "Table",
      title: "Affected",
      columns: [{ path: ["ref"], label: "Object", type: "ref" }],
      rows: [
        { ref: { type: "demo.item", id: "1", title: "Own item" } },
        { ref: { type: "mail.message", id: "m1", title: "Kündigung Müller" } },
      ],
    };
    const routes = createCapabilityRoutes({
      getCapability: async () => capability,
      getApp: async () => ({ ...summary(capability), routes: ["/api/demo", "/app/demo"] }),
      authenticate,
      fetch: async () => Response.json({ ...reviewFixture(), view: { version: 1, blocks: [table] } }),
    });
    const response = await routes.request("/capabilities/v1/actions/demo/send/review", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: {} }),
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(JSON.stringify(body)).not.toContain("Kündigung Müller");
    expect(body.view.blocks[0].rows).toEqual([
      { ref: { type: "demo.item", id: "1", title: "Own item" } },
      { ref: { type: "mail.message", id: "m1" } },
    ]);
  });

  test("rejects an Action review that is not advertised", async () => {
    let requested = false;
    const routes = createCapabilityRoutes({
      getCapability: async () => entry(),
      authenticate,
      fetch: async () => {
        requested = true;
        return Response.json({ message: "Unexpected review." });
      },
    });
    const response = await routes.request("/capabilities/v1/actions/demo/missing/review", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: {} }),
    });

    expect(response.status).toBe(404);
    expect(requested).toBe(false);
  });

  test("rejects an invalid successful Action review", async () => {
    const routes = createCapabilityRoutes({
      getCapability: async () => entry(),
      authenticate,
      fetch: async () => Response.json({ message: 42 }),
    });
    const response = await routes.request("/capabilities/v1/actions/demo/rename/review", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { id: "one", name: "Two" } }),
    });

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: "INVALID_APP_RESPONSE" });
  });

  test("passes a rememberable Action review without a scope through, so that call asks every time", async () => {
    const routes = createCapabilityRoutes({
      getCapability: async () => entry(),
      authenticate,
      fetch: async () => Response.json({ message: "Rename one to Two." }),
    });
    const response = await routes.request("/capabilities/v1/actions/demo/rename/review", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { id: "one", name: "Two" } }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ message: "Rename one to Two." });
  });

  test("rejects a scope from an Action review that cannot be remembered", async () => {
    const capability = entry();
    const { approval: _approval, ...rename } = capability.manifest.actions[0]!;
    const routes = createCapabilityRoutes({
      getCapability: async () => ({ ...capability, manifest: { ...capability.manifest, actions: [rename] } }),
      authenticate,
      fetch: async () => Response.json({ message: "Rename one to Two.", approvalScope: "item:one" }),
    });
    const response = await routes.request("/capabilities/v1/actions/demo/rename/review", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { id: "one", name: "Two" } }),
    });

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: "INVALID_APP_RESPONSE" });
  });
});

test("shared catalog loader rejects limits outside the public schema", async () => {
  await expect(loadCapabilityCatalogPage({ limit: 26 }, { listApps: async () => [] })).rejects.toThrow("between 1 and 25");
});

test("Command resolution uses APP_URL and the live owning route without invoking the provider", async () => {
  const capability = entry();
  const app = buildCapabilityRoutes({
    authenticate,
    getCapability: async () => capability,
    listApps: async () => [{ ...summary(capability), routes: ["/app/demo"] }],
    appUrl: async () => "https://public.example.test",
    fetch: async () => {
      throw new Error("Commands must not invoke providers");
    },
  });
  const response = await app.request("http://internal/capabilities/v1/commands/demo/compose", {
    method: "POST",
    body: JSON.stringify({ input: {}, returnTo: "/app/contacts" }),
    headers: { "content-type": "application/json" },
  });
  expect(response.status).toBe(200);
  const data = await response.json();
  expect(new URL(data.href).origin).toBe("https://public.example.test");
  expect(new URL(data.href).searchParams.get("commandReturn")).toBe("/app/contacts");
  const invalid = await app.request("http://internal/capabilities/v1/commands/demo/compose", {
    method: "POST",
    body: JSON.stringify({ input: { unexpected: true } }),
  });
  expect(invalid.status).toBe(400);
});

test("a Command link of an app built with another protocol version names the update", async () => {
  const capability = entry();
  const app = buildCapabilityRoutes({
    authenticate,
    listApps: async () => [{ ...summary(capability), invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION - 1, routes: ["/app/demo"] }],
    getCapability: async () => null,
  });
  const response = await app.request("/capabilities/v1/commands/demo/compose", { method: "POST", body: JSON.stringify({ input: {} }) });
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ code: "APP_UPDATE_REQUIRED" });
});

test("Command links enforce the current target rule before loading its manifest", async () => {
  const capability = entry();
  let manifestReads = 0;
  const target: AppRegistryEntry = { ...summary(capability), routes: ["/app/demo"], access: { kind: "roles", roles: ["admin"] } };
  const app = buildCapabilityRoutes({
    authenticate,
    listApps: async () => [target],
    getCapability: async () => {
      manifestReads++;
      return capability;
    },
    appUrl: async () => "https://public.example.test",
  });
  // The key of an object is never an administrator.
  const denied = await app.request("/capabilities/v1/commands/demo/compose", {
    method: "POST",
    body: JSON.stringify({ input: {} }),
  });
  expect(denied.status).toBe(403);
  expect(await denied.json()).toMatchObject({ code: "app_access_denied", app: "demo" });
  expect(manifestReads).toBe(0);
});

test("a Command cannot direct the user into another app's owned route", async () => {
  const capability = entry();
  const app = buildCapabilityRoutes({
    authenticate,
    getCapability: async () => capability,
    listApps: async () => [{ ...summary(capability), id: "other", routes: ["/app/demo"] }],
    appUrl: async () => "https://public.example.test",
  });
  const response = await app.request("http://internal/capabilities/v1/commands/demo/compose", {
    method: "POST",
    body: JSON.stringify({ input: {} }),
  });
  expect(response.status).toBe(503);
});

test("ordinary invocation seals a stream offer and the transfer route accepts only that caller", async () => {
  const { dispatchCapabilityStream } = await import("./capability-streams");
  const streamDefinition = compileCapabilities(
    "demo",
    defineCapabilities({
      protocolVersion: 3,
      queries: {
        content: {
          title: "Read content",
          description: "Read bytes",
          input: z.object({}).strict(),
          data: z.object({}),
          openWorld: false,
          stream: { direction: "read", maxBytes: 3, read: async () => new Response("abc") },
          run: () => ok({ data: {} }),
        },
      },
    }),
  );
  const app = { ...entry(), manifest: streamDefinition.manifest };
  const offer = {
    id: "provider-private-id",
    direction: "read",
    mediaType: "text/plain",
    size: 3,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  const result = await dispatchCapability({
    request: new Request("http://cloud.test/api/capabilities/v1/queries/demo/content"),
    kind: "queries",
    appId: "demo",
    capabilityId: "content",
    input: {},
    origin: "http",
    dependencies: { getCapability: async () => app, fetch: async () => Response.json({ data: {}, stream: offer }) },
  });
  expect(result.status).toBe(200);
  const body = await result.json();
  expect(body.stream.id).not.toBe(offer.id);
  const response = await dispatchCapabilityStream(
    new Request("http://cloud.test/api/capabilities/v1/streams/read", { headers: { "x-cloud-stream-id": body.stream.id } }),
    resourceAuthority,
    "read",
    {
      getCapability: async () => app,
      withActiveSigner,
      signInvocation: signInvocationToken,
      fetch: async (_url, init) => {
        const forwarded = JSON.parse(Buffer.from(new Headers(init?.headers).get("x-cloud-stream-offer")!, "base64url").toString());
        expect(forwarded).toEqual(offer);
        return new Response("abc");
      },
    },
  );
  expect(await response.text()).toBe("abc");
});

test("the browser file chooser browses and reads a provider through Core's routes and sealed streams", async () => {
  const { invokeCompiledCapability } = await import("../_internal/capabilities");
  const { invokeCapabilityStream } = await import("../_internal/capability-streams");
  const contract = await import("../contracts/file-provider");
  const { listProviderFolder, loadFileProviders, readProviderFile } = await import("../browser/file-providers");
  const bytes = "quarterly numbers";
  const listed = { kind: "file" as const, id: "report", name: "report.txt", size: bytes.length, mediaType: "text/plain" };
  const provider = compileCapabilities(
    "drive",
    defineCapabilities({
      protocolVersion: 3,
      queries: {
        "folder.list": {
          title: "List",
          description: "List one folder.",
          input: contract.FileProviderListInputSchema,
          data: contract.FileProviderListDataSchema,
          openWorld: false,
          run: async () => ok({ data: { writable: false, items: [listed], next: null }, page: capabilityPage(null) }),
        },
        "file.read": {
          title: "Read",
          description: "Read one file.",
          input: contract.FileProviderReadInputSchema,
          data: contract.FileProviderReadDataSchema,
          openWorld: false,
          stream: { direction: "read", maxBytes: 64, read: async () => new Response(bytes) },
          run: async ({ id }) =>
            ok({
              data: {},
              stream: {
                id: `private:${id}`,
                direction: "read",
                mediaType: "text/plain",
                size: bytes.length,
                expiresAt: new Date(Date.now() + 60_000).toISOString(),
              },
            }),
        },
      },
      fileProvider: { list: "folder.list", read: "file.read" },
    }),
  );
  const app: CapabilityRegistryEntry = { ...entry("drive"), appName: "Drive", manifest: provider.manifest };
  const context = {
    actor: resourceAuthority.actor,
    accessSubject: resourceAuthority.accessSubject,
    user: null,
    requestId: "file-chooser-wire",
    locale: "en",
    origin: "http" as const,
    signal: new AbortController().signal,
  };
  const upstream: string[] = [];
  const routes = createCapabilityRoutes({
    listApps: async () => [summary(app)],
    getCapability: async (appId) => (appId === app.appId ? app : null),
    authenticate,
    // The provider side, as the framework mounts it in the provider app.
    fetch: async (url, init) => {
      const request = new Request(url, init);
      const path = new URL(request.url).pathname.split("/").map(decodeURIComponent);
      upstream.push(path.slice(path.indexOf("v1") + 1).join("/"));
      if (path.includes("streams")) {
        return invokeCapabilityStream({ compiled: provider, kind: "queries", localId: path.at(-2)!, verb: path.at(-1)!, request, context });
      }
      const { input } = (await request.json()) as { input: unknown };
      const result = await invokeCompiledCapability({
        compiled: provider,
        kind: "query",
        localId: path.at(-1)!,
        input,
        expectedSchemaHash: request.headers.get("x-cloud-capability-schema-hash"),
        context,
      });
      return result.ok ? Response.json(result.data) : Response.json(result.error, { status: result.error.status });
    },
  });
  // The browser module's own requests, unchanged, against Core's routes.
  const streamIds: string[] = [];
  const caller = {
    locale: "en",
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      const streamId = new Headers(init?.headers).get("x-cloud-stream-id");
      if (streamId) streamIds.push(streamId);
      return routes.request(String(url).replace(/^\/api/, ""), init);
    },
  };

  const [source] = await loadFileProviders(caller);
  expect(source).toMatchObject({ appId: "drive", list: "folder.list", read: "file.read", maxBytes: 64 });
  const page = await listProviderFolder(source!, {}, caller);
  expect(page).toEqual({ items: [listed], next: null, writable: false, incomplete: false });
  const file = await readProviderFile(source!, listed, { ...caller, maxBytes: 64, accept: "text/*" });
  expect(await file.text()).toBe(bytes);
  expect(file.type).toStartWith("text/plain");
  // The browser only ever holds Core's sealed stream ID; Core opens it and lets the read through to the provider.
  expect(streamIds).toHaveLength(1);
  expect(streamIds[0]).not.toContain("private:report");
  expect(upstream).toEqual(["queries/folder.list", "queries/file.read", "streams/queries/file.read/read"]);
  await expect(readProviderFile(source!, listed, { ...caller, maxBytes: 4 })).rejects.toMatchObject({ code: "FILE_TOO_LARGE" });
});

test("the browser saves into a provider through Core's routes: it creates once, keeps a taken name, and stops where it may not write", async () => {
  const { invokeCompiledCapability } = await import("../_internal/capabilities");
  const { invokeCapabilityStream } = await import("../_internal/capability-streams");
  const contract = await import("../contracts/file-provider");
  const { loadFileProviders, saveProviderFile } = await import("../browser/file-providers");
  const stored = new Map<string, string>([["docs/taken.txt", "old"]]);
  const refuse = (code: string, status: number) => {
    throw { code, message: code, status };
  };
  const provider = compileCapabilities(
    "drive",
    defineCapabilities({
      protocolVersion: 3,
      queries: {
        "folder.list": {
          title: "List",
          description: "List one folder.",
          input: contract.FileProviderListInputSchema,
          data: contract.FileProviderListDataSchema,
          openWorld: false,
          run: async () => ok({ data: { writable: true, items: [], next: null } }),
        },
        "file.read": {
          title: "Read",
          description: "Read one file.",
          input: contract.FileProviderReadInputSchema,
          data: contract.FileProviderReadDataSchema,
          openWorld: false,
          stream: { direction: "read", maxBytes: 64, read: async () => new Response("") },
          run: async () => refuse("not_found", 404),
        },
      },
      actions: {
        "file.save": {
          title: "Save",
          description: "Create one new file.",
          input: contract.FileProviderSaveInputSchema,
          data: contract.FileProviderSaveDataSchema,
          openWorld: false,
          destructive: false,
          idempotency: "required",
          stream: {
            direction: "write",
            maxBytes: 64,
            write: async (stream, body) => {
              const path = stream.id.replace(/^private:/, "");
              if (stored.has(path)) refuse(contract.FILE_PROVIDER_NAME_CONFLICT, 409);
              stored.set(path, await new Response(body).text());
              return {
                data: { file: { id: `id:${path}`, name: stream.name!, size: stream.size } },
                links: [{ rel: "open", href: "/app/drive" }],
              };
            },
            status: async () => ({ state: "open" }),
            abort: async () => undefined,
          },
          run: async (input) => {
            // The caller may browse this folder but not write into it; listing it is not a grant.
            if (input.parent === "shared") refuse("forbidden", 403);
            if (stored.has(`${input.parent}/${input.name}`)) refuse(contract.FILE_PROVIDER_NAME_CONFLICT, 409);
            return ok({
              data: {},
              stream: {
                id: `private:${input.parent}/${input.name}`,
                direction: "write",
                name: input.name,
                mediaType: input.mediaType,
                size: input.size,
                expiresAt: new Date(Date.now() + 60_000).toISOString(),
              },
            });
          },
        },
      },
      fileProvider: { list: "folder.list", read: "file.read", save: "file.save" },
    }),
  );
  const app: CapabilityRegistryEntry = { ...entry("drive"), appName: "Drive", manifest: provider.manifest };
  const context = {
    actor: resourceAuthority.actor,
    accessSubject: resourceAuthority.accessSubject,
    user: null,
    requestId: "file-saver-wire",
    locale: "en",
    origin: "http" as const,
    signal: new AbortController().signal,
  };
  const upstream: string[] = [];
  const routes = createCapabilityRoutes({
    listApps: async () => [summary(app)],
    getCapability: async (appId) => (appId === app.appId ? app : null),
    authenticate,
    fetch: async (url, init) => {
      const request = new Request(url, init);
      const path = new URL(request.url).pathname.split("/").map(decodeURIComponent);
      upstream.push(path.slice(path.indexOf("v1") + 1).join("/"));
      if (path.includes("streams")) {
        const kind = path.at(-3) === "actions" ? "actions" : "queries";
        return invokeCapabilityStream({ compiled: provider, kind, localId: path.at(-2)!, verb: path.at(-1)!, request, context });
      }
      const { input } = (await request.json()) as { input: unknown };
      const result = await invokeCompiledCapability({
        compiled: provider,
        kind: path.includes("actions") ? "action" : "query",
        localId: path.at(-1)!,
        input,
        expectedSchemaHash: request.headers.get("x-cloud-capability-schema-hash"),
        context: { ...context, idempotencyKey: request.headers.get("idempotency-key") ?? undefined },
      });
      if (result.ok) return Response.json(result.data);
      const { status, ...error } = result.error;
      return Response.json(error, { status });
    },
  });
  const streamIds: string[] = [];
  const caller = {
    locale: "en",
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      const streamId = new Headers(init?.headers).get("x-cloud-stream-id");
      if (streamId) streamIds.push(streamId);
      return routes.request(String(url).replace(/^\/api/, ""), init);
    },
  };

  const [source] = await loadFileProviders(caller);
  expect(source?.save).toEqual({ id: "file.save", maxBytes: 64 });
  const body = new Blob(["quarterly numbers"], { type: "text/plain" });
  const saved = await saveProviderFile(source!, { parent: "docs", name: "q3.txt", body, idempotencyKey: crypto.randomUUID() }, caller);
  expect(saved).toEqual({ id: "id:docs/q3.txt", name: "q3.txt", size: 17, href: "/app/drive" });
  expect(stored.get("docs/q3.txt")).toBe("quarterly numbers");
  // The browser only holds Core's sealed stream ID, never the provider's.
  expect(streamIds).toHaveLength(1);
  expect(streamIds[0]).not.toContain("private:");

  const save = (parent: string, name: string) =>
    saveProviderFile(source!, { parent, name, body, idempotencyKey: crypto.randomUUID() }, caller);
  await expect(save("docs", "taken.txt")).rejects.toMatchObject({ code: contract.FILE_PROVIDER_NAME_CONFLICT, status: 409 });
  expect(stored.get("docs/taken.txt")).toBe("old");
  await expect(save("shared", "q3.txt")).rejects.toMatchObject({ code: "forbidden", status: 403 });
  expect(upstream.filter((path) => path.startsWith("streams"))).toEqual(["streams/actions/file.save/write"]);
});

// These exact malformed values also run through the app producer; neither boundary may drift.
describe("policy review and receipt validation", () => {
  for (const { name, review, valid, policy } of reviewCases())
    test(`Core review: ${name}`, async () => {
      const compiled = compileReviewFixture(policy);
      const capability = { ...entry(), manifest: compiled.manifest, presentation: compiled.presentation };
      const routes = createCapabilityRoutes({
        getCapability: async () => capability,
        authenticate,
        fetch: async () => Response.json(review),
      });
      const response = await routes.request("/capabilities/v1/actions/demo/send/review", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: {} }),
      });
      expect(response.status).toBe(valid ? 200 : 502);
      if (valid) expect(await response.json()).toEqual(review);
      else expect(await response.json()).toMatchObject({ code: "INVALID_APP_RESPONSE" });
    });
  for (const { name, receipt, links, valid } of receiptCases())
    test(`Core receipt: ${name}`, async () => {
      const capability = { ...entry(), manifest: compileReviewFixture().manifest };
      const response = await dispatchCapability({
        origin: "http",
        appId: "demo",
        capabilityId: "send",
        kind: "actions",
        request: new Request("https://cloud.example.test/api/capabilities/v1/actions/demo/send", {
          method: "POST",
          headers: { "idempotency-key": "fixed-key" },
        }),
        input: {},
        dependencies: {
          getCapability: async () => capability,
          fetch: async () => Response.json({ data: {}, receipt, ...(links ? { links } : {}) }),
        },
      });
      expect(response.status).toBe(valid ? 200 : 502);
      if (!valid) expect(await response.json()).toMatchObject({ code: "INVALID_APP_RESPONSE" });
    });
  for (const [receipt, links, valid] of [
    [{ text: "Queued" }, undefined, true],
    [{ text: "{missing}" }, undefined, false],
    [{ text: "Queued", preview: { kind: "page", title: "Page", body: "Text", format: "plain", truncated: true } }, undefined, false],
    [
      { text: "Queued", preview: { kind: "page", title: "Page", body: "Text", format: "plain", truncated: true } },
      [{ rel: "open", href: "/app/demo" }],
      false,
    ],
    [
      {
        text: "Queued",
        preview: {
          kind: "message",
          from: { name: "Ops" },
          to: [{ name: "Lea" }],
          subject: "Hi",
          body: "Text",
          format: "plain",
          more: { bcc: 2 },
        },
      },
      undefined,
      false,
    ],
    [
      { text: "Queued", preview: { kind: "message", to: [{ name: "Lea" }], subject: "Hi", body: "Text", format: "plain" } },
      undefined,
      false,
    ],
  ] as const)
    test(`Core receipt ${JSON.stringify(receipt)} ${!!links}`, async () => {
      const capability = { ...entry(), manifest: compileReviewFixture().manifest };
      const result = await dispatchCapability({
        origin: "http",
        appId: "demo",
        capabilityId: "send",
        kind: "actions",
        request: new Request("https://cloud.example.test/api/capabilities/v1/actions/demo/send", {
          method: "POST",
          headers: { "idempotency-key": "fixed-key" },
        }),
        input: {},
        dependencies: {
          getCapability: async () => capability,
          fetch: async () => Response.json({ data: {}, receipt, ...(links ? { links } : {}) }),
        },
      });
      expect(result.status).toBe(valid ? 200 : 502);
      if (!valid) expect(await result.json()).toMatchObject({ code: "INVALID_APP_RESPONSE" });
    });
  for (const { name, result: wire, valid } of outcomeCheckCases())
    test(`Core outcome check: ${name}`, async () => {
      const capability = { ...entry(), manifest: compileReviewFixture().manifest };
      const result = await dispatchCapability({
        origin: "http",
        appId: "demo",
        capabilityId: "check",
        kind: "queries",
        request: new Request("https://cloud.example.test/api/capabilities/v1/queries/demo/check"),
        input: { id: "one" },
        dependencies: {
          getCapability: async () => capability,
          fetch: async () => Response.json(wire),
        },
      });
      expect(result.status).toBe(valid ? 200 : 502);
      if (valid) expect(await result.json()).toEqual(wire);
      else expect(await result.json()).toMatchObject({ code: "INVALID_APP_RESPONSE" });
    });
  test("Query results cannot carry receipts", async () => {
    const result = await dispatchCapability({
      origin: "http",
      appId: "demo",
      capabilityId: "get",
      kind: "queries",
      request: new Request("https://cloud.example.test/api/capabilities/v1/queries/demo/get"),
      input: { id: "one" },
      dependencies: {
        getCapability: async () => entry(),
        fetch: async () => Response.json({ data: { id: "one" }, receipt: { text: "Read" } }),
      },
    });
    expect(result.status).toBe(502);
    expect(await result.json()).toMatchObject({ code: "INVALID_APP_RESPONSE" });
  });
  test("invalid receipts on dispatched non-idempotent Actions keep unknown-outcome handling", async () => {
    const result = await dispatchCapability({
      origin: "http",
      appId: "demo",
      capabilityId: "rename",
      kind: "actions",
      request: new Request("https://cloud.example.test/api/capabilities/v1/actions/demo/rename", { method: "POST" }),
      input: { id: "one", name: "Two" },
      dependencies: {
        getCapability: async () => entry(),
        fetch: async () => Response.json({ data: { id: "one", name: "Two" }, receipt: { text: "{missing}" } }),
      },
    });
    expect(result.status).toBe(502);
    expect(await result.json()).toMatchObject({ code: "ACTION_OUTCOME_UNKNOWN" });
  });
});

// Keep elapsed dispatch time independent of wall-clock time and timer delivery.
const dispatchClock = () => {
  jest.useFakeTimers();
  let elapsed = 0;
  const now = spyOn(performance, "now").mockImplementation(() => elapsed);
  return {
    advance(ms: number, deliverTimers = true) {
      elapsed += ms;
      if (deliverTimers) jest.advanceTimersByTime(ms);
    },
    restore() {
      now.mockRestore();
      jest.useRealTimers();
    },
  };
};
const queryDispatch = (dependencies: CapabilityRouteDependencies, signal?: AbortSignal) =>
  dispatchCapability({
    request: new Request("http://cloud.test/capabilities", { signal }),
    kind: "queries",
    origin: "http",
    appId: "demo",
    capabilityId: "get",
    input: { id: "one" },
    dependencies,
  });

describe("complete capability dispatch deadline", () => {
  test("queries survive 15 seconds; reviews, actions and discovery keep their budgets", async () => {
    const clock = dispatchClock();
    const fetch = mock(async () => Response.json({ data: { id: "one" } }));
    try {
      expect(capabilityTimeoutMs("query")).toBe(45_000);
      expect(capabilityTimeoutMs("review", { queryTimeoutMs: 45_000 })).toBe(15_000);
      expect(capabilityTimeoutMs("action")).toBe(30_000);
      expect(CAPABILITY_DISCOVERY_TIMEOUT_MS).toBe(15_000);
      const getCapability = async () => {
        clock.advance(16_000);
        return entry();
      };
      expect((await queryDispatch({ getCapability, fetch })).status).toBe(200);
      const review = await dispatchCapability({
        request: new Request("http://cloud.test/capabilities"),
        kind: "actions",
        review: true,
        origin: "http",
        appId: "demo",
        capabilityId: "rename",
        input: { id: "one", name: "Two" },
        dependencies: { getCapability, fetch },
      });
      expect(review.status).toBe(504);
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      clock.restore();
    }
  });

  test("expires a stalled registry read and never dispatches its late result", async () => {
    const clock = dispatchClock();
    const registry = Promise.withResolvers<CapabilityRegistryEntry | null>();
    const entered = Promise.withResolvers<void>();
    const fetch = mock(async () => Response.json({ data: { id: "one" } }));
    const signInvocation = mock(async () => {
      throw new Error("Unexpected signing");
    });
    try {
      const pending = queryDispatch({
        getCapability: () => {
          entered.resolve();
          return registry.promise;
        },
        fetch,
        signInvocation,
      });
      await entered.promise;
      clock.advance(45_000);
      const response = await pending;
      expect(response.status).toBe(504);
      expect(await response.json()).toMatchObject({ code: "DEADLINE_EXCEEDED", details: { retrySafe: true } });
      registry.resolve(entry());
      await registry.promise;
      await Promise.resolve();
      expect(signInvocation).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      registry.resolve(null);
      clock.restore();
    }
  });

  test("checks monotonic elapsed time before starting auth when a timer was delayed", async () => {
    const clock = dispatchClock();
    const signInvocation = mock(async () => {
      throw new Error("Unexpected signing");
    });
    const fetch = mock(async () => Response.json({ data: { id: "one" } }));
    try {
      const response = await queryDispatch({
        getCapability: async () => {
          clock.advance(45_001, false);
          return entry();
        },
        signInvocation,
        fetch,
      });
      expect(response.status).toBe(504);
      expect(signInvocation).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      clock.restore();
    }
  });

  test("auth gets only the remaining budget and cannot sign or fetch after a stall", async () => {
    const clock = dispatchClock();
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let late: Promise<unknown> | undefined;
    const signInvocation = mock(async () => {
      throw new Error("Unexpected signing");
    });
    const fetch = mock(async () => Response.json({ data: { id: "one" } }));
    const stalledSigner: typeof withActiveSigner = (purpose, callback, options) => {
      expect(options?.timeoutMs).toBe(39_000);
      entered.resolve();
      const result = resume.promise.then(() => withActiveSigner(purpose, callback, options));
      late = result.catch(() => undefined);
      return result;
    };
    try {
      const pending = queryDispatch({
        getCapability: async () => {
          clock.advance(6_000);
          return entry();
        },
        withActiveSigner: stalledSigner,
        signInvocation,
        fetch,
      });
      await entered.promise;
      clock.advance(39_000);
      expect((await pending).status).toBe(504);
      resume.resolve();
      await late;
      expect(signInvocation).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      resume.resolve();
      clock.restore();
    }
  });

  for (const cancel of [false, true]) {
    test(`stalled response body is cancelled on ${cancel ? "caller cancel (499)" : "deadline (504)"}`, async () => {
      const clock = dispatchClock();
      const controller = new AbortController();
      const reading = Promise.withResolvers<void>();
      const cancelled = mock(() => {});
      let upstreamSignal: AbortSignal | null | undefined;
      try {
        const pending = queryDispatch(
          {
            getCapability: async () => entry(),
            fetch: async (_url, init) => {
              upstreamSignal = init?.signal;
              return new Response(
                new ReadableStream<Uint8Array>(
                  {
                    pull() {
                      reading.resolve();
                    },
                    cancel: cancelled,
                  },
                  { highWaterMark: 0 },
                ),
              );
            },
          },
          controller.signal,
        );
        await reading.promise;
        // Allow the bounded reader to acquire the body before aborting.
        await Promise.resolve();
        if (cancel) controller.abort();
        else clock.advance(45_000);
        const response = await pending;
        expect(response.status).toBe(cancel ? 499 : 504);
        expect(await response.json()).toMatchObject({ code: cancel ? "REQUEST_CANCELLED" : "DEADLINE_EXCEEDED" });
        expect(upstreamSignal?.aborted).toBe(true);
        expect(cancelled).toHaveBeenCalledTimes(1);
      } finally {
        clock.restore();
      }
    });
  }

  test("an already-cancelled caller does no registry or upstream work", async () => {
    const controller = new AbortController();
    controller.abort();
    const getCapability = mock(async () => entry());
    const fetch = mock(async () => Response.json({ data: { id: "one" } }));
    expect((await queryDispatch({ getCapability, fetch }, controller.signal)).status).toBe(499);
    expect(getCapability).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  for (const [path, seconds] of [
    ["queries/demo/get", 55],
    ["actions/demo/rename", 40],
    ["actions/demo/rename/review", 25],
  ] as const) {
    test(`HTTP owner raises and restores its timeout for ${path}`, async () => {
      const calls: number[] = [];
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const routes = createCapabilityRoutes({
        authenticate,
        getCapability: async () => entry(),
        fetch: async () => {
          entered.resolve();
          await release.promise;
          return path.endsWith("review")
            ? Response.json({ message: "Rename?" })
            : Response.json({ data: { id: "one", ...(path.startsWith("actions") ? { name: "Two" } : {}) } });
        },
      });
      const pending = routes.request(
        `/capabilities/v1/${path}`,
        {
          method: "POST",
          body: JSON.stringify({ input: path.startsWith("actions") ? { id: "one", name: "Two" } : { id: "one" } }),
        },
        { timeout: (_request: Request, value: number) => calls.push(value) },
      );
      try {
        await entered.promise;
        expect(calls).toEqual([seconds]);
      } finally {
        release.resolve();
      }
      expect((await pending).status).toBe(200);
      expect(calls).toEqual([seconds, 10]);
    });
  }
  test("HTTP owner restores the normal timeout on a dispatch failure", async () => {
    const calls: number[] = [];
    const routes = createCapabilityRoutes({
      authenticate,
      getCapability: async () => {
        throw new Error("registry unavailable");
      },
    });
    const response = await routes.request(
      "/capabilities/v1/queries/demo/get",
      {
        method: "POST",
        body: JSON.stringify({ input: { id: "one" } }),
      },
      { timeout: (_request: Request, value: number) => calls.push(value) },
    );
    expect(response.status).toBe(503);
    expect(calls).toEqual([55, 10]);
  });
});

test("a stalled execution-history write cannot hold a Query response beyond its budget", async () => {
  const clock = dispatchClock();
  const entered = Promise.withResolvers<void>();
  const record = Promise.withResolvers<string>();
  const previous = recordExecution;
  recordExecution = () => {
    entered.resolve();
    return record.promise;
  };
  try {
    const pending = queryDispatch({ getCapability: async () => entry(), fetch: async () => Response.json({ data: { id: "one" } }) });
    await entered.promise;
    clock.advance(45_000);
    expect((await pending).status).toBe(200);
  } finally {
    record.resolve("recorded");
    recordExecution = previous;
    clock.restore();
  }
});

test("catalog app access filters before manifest lookup and pagination", async () => {
  const legacy = entry("legacy");
  const hidden = entry("hidden");
  const lookedUp: string[] = [];
  const dependencies: Pick<CapabilityRouteDependencies, "listApps" | "getCapability"> = {
    listApps: async () => [summary(legacy), { ...summary(hidden), access: { kind: "roles", roles: ["admin"] } }],
    getCapability: async (id) => {
      lookedUp.push(id);
      return id === legacy.appId ? legacy : hidden;
    },
  };
  const catalog = await loadCapabilityCatalogPage({ limit: 1 }, dependencies, "en", resourceAuthority);
  expect(catalog.apps.map((app) => app.appId)).toEqual(["legacy"]);
  expect(catalog.page).toEqual({ hasMore: false });
  expect(lookedUp).toEqual(["legacy"]);
  const routes = createCapabilityRoutes({ ...dependencies, authenticate });
  const response = await routes.request("/capabilities/v1/catalog");
  expect(response.status).toBe(200);
  expect(await response.text()).not.toContain("hidden");
});

test("invocation issuance preserves structured app denial and never reaches the provider", async () => {
  const fetch = mock(async () => Response.json({ data: { id: "one" } }));
  const response = await queryDispatch({
    getCapability: async () => entry(),
    signInvocation: async () => {
      throw new AppAccessDeniedError(summary(entry()));
    },
    fetch,
  });
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ code: "app_access_denied", app: "demo" });
  expect(fetch).not.toHaveBeenCalled();
});

test("OAuth scope denial records exactly one denied capability execution", async () => {
  const rows: Parameters<typeof recordExecution>[0][] = [];
  const previous = recordExecution;
  recordExecution = async (input) => {
    rows.push(input);
    return "recorded";
  };
  try {
    const response = await dispatchCapability({
      request: new Request("https://cloud.test/capabilities", { method: "POST" }),
      kind: "actions",
      appId: "demo",
      capabilityId: "rename",
      input: {},
      origin: "http",
      authority: { ...resourceAuthority, credentialKind: "oauth", scopes: ["read"] },
      dependencies: {
        getCapability: async () => {
          throw new Error("Must reject before registry lookup");
        },
      },
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ code: "FORBIDDEN", message: "Insufficient credential scope" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "denied", errorCode: "FORBIDDEN", capability: "demo.rename", kind: "action" });
  } finally {
    recordExecution = previous;
  }
});

test("calendar sources are discovered and read through Core's normal capability routes", async () => {
  setSystemTime(new Date("2026-03-01T00:00:00Z"));
  const { invokeCompiledCapability } = await import("../_internal/capabilities");
  const contract = await import("../contracts/calendar-source");
  const { listCalendarSources, readCalendarEvents } = await import("../capabilities/server");
  const descriptor = { id: "team", name: "Team", suggested: true, visibility: "details" as const, writable: false };
  const deadline = {
    type: "deadline" as const,
    id: "review",
    calendarId: "team",
    title: "Review",
    due: { kind: "date" as const, date: "2026-03-20" },
    done: false,
    occurrence: null,
    ref: null,
    open: null,
    version: "v1",
  };
  const provider = compileCapabilities(
    "absence",
    defineCapabilities({
      protocolVersion: 3,
      queries: {
        calendars: {
          title: "Calendars",
          description: "List calendars.",
          input: contract.CalendarListInputSchema,
          data: contract.CalendarListDataSchema,
          openWorld: false,
          run: async () => ok({ data: { items: [descriptor], next: null }, page: capabilityPage(null) }),
        },
        events: {
          title: "Events",
          description: "Read calendar items.",
          input: contract.CalendarEventsInputSchema,
          data: contract.CalendarEventsDataSchema,
          openWorld: false,
          run: async () => ok({ data: { items: [deadline], next: null }, page: capabilityPage(null) }),
        },
      },
      calendarSource: { calendars: "calendars", events: "events" },
    }),
  );
  const app: CapabilityRegistryEntry = { ...entry("absence"), manifest: provider.manifest };
  const upstream: string[] = [];
  const routes = createCapabilityRoutes({
    listApps: async () => [summary(app)],
    getCapability: async (id) => (id === app.appId ? app : null),
    authenticate,
    fetch: async (url, init) => {
      const request = new Request(url, init);
      const localId = new URL(request.url).pathname.split("/").at(-1)!;
      upstream.push(localId);
      const { input } = await request.json();
      const result = await invokeCompiledCapability({
        compiled: provider,
        kind: "query",
        localId,
        input,
        expectedSchemaHash: request.headers.get("x-cloud-capability-schema-hash"),
        context: {
          actor: resourceAuthority.actor,
          accessSubject: resourceAuthority.accessSubject,
          user: null,
          requestId: "calendar-wire",
          locale: "en",
          origin: "http",
          signal: request.signal,
        },
      });
      return result.ok ? Response.json(result.data) : Response.json(result.error, { status: result.error.status });
    },
  });
  const previous = env.CLOUD_CORE_INTERNAL_ORIGIN;
  const publicOrigin = "https://cloud.example.test";
  // The trusted cookie transport reads app.url to stamp Core's required Origin.
  // This unit fixture supplies that setting instead of consulting infrastructure.
  const appUrl = spyOn(settings, "get").mockResolvedValue(`${publicOrigin}/configured/path`);
  Object.defineProperty(env, "CLOUD_CORE_INTERNAL_ORIGIN", { value: "http://core.test", configurable: true });
  try {
    const credentials = {
      cookie: "session_token=session-token",
      requestId: "calendar-wire",
      locale: "en",
      transport: async (request: Request) => {
        expect(request.headers.get("Origin")).toBe(publicOrigin);
        return routes.request(new Request(request.url.replace("/api/", "/"), request));
      },
    };
    const sources = await listCalendarSources(credentials, { deadline: Date.now() + 2500 });
    expect(sources).toMatchObject([{ appId: "absence", state: "ok", calendars: [descriptor] }]);
    const result = await readCalendarEvents({
      credentials,
      calendars: [{ appId: "absence", calendarId: "team" }],
      from: "2026-03-01T00:00:00Z",
      to: "2026-04-01T00:00:00Z",
      deadline: Date.now() + 2500,
    });
    expect(result.items).toEqual([{ ...deadline, appId: "absence" }]);
    expect(result.sources).toEqual([{ appId: "absence", state: "ok", error: null }]);
    expect(upstream).toEqual(["calendars", "events"]);
    expect(appUrl.mock.calls.every(([key]) => key === "app.url")).toBe(true);
  } finally {
    appUrl.mockRestore();
    Object.defineProperty(env, "CLOUD_CORE_INTERNAL_ORIGIN", { value: previous, configurable: true });
    setSystemTime();
  }
});

test("resource target and refs traverse HTTP, dispatcher, review and provider without entering input", async () => {
  const { invokeCompiledCapability, reviewCompiledCapability } = await import("../_internal/capabilities");
  const built = compileCapabilities(
    "demo",
    defineCapabilities({
      protocolVersion: 3,
      types: { folder: { title: "Folder", description: "A folder." } },
      actions: {
        move: {
          target: "folder",
          refs: { destination: "folder" },
          title: "Move",
          description: "Move an item between folders.",
          input: z.object({ id: z.string().describe("Item in the folder.") }).strict(),
          data: z.object({ from: z.string(), to: z.string() }).strict(),
          destructive: false,
          openWorld: false,
          idempotency: "none",
          review: (_, context) => ok({ message: `Move from ${context.target?.id} to ${context.refs?.destination?.id}.` }),
          run: (_, context) => ok({ data: { from: context.target?.id ?? "missing", to: context.refs?.destination?.id ?? "missing" } }),
        },
      },
    }),
  );
  const app = { ...entry(), manifest: built.manifest };
  const body = {
    target: { type: "demo.folder", id: "source" },
    refs: { destination: { type: "demo.folder", id: "destination" } },
    input: { id: "item" },
  };
  const calls: unknown[] = [];
  const routes = createCapabilityRoutes({
    authenticate,
    getCapability: async () => app,
    fetch: async (url, init) => {
      const forwarded = JSON.parse(String(init?.body));
      calls.push(forwarded);
      const request = new Request(url, init);
      const invocation = {
        compiled: built,
        localId: "move",
        ...forwarded,
        expectedSchemaHash: request.headers.get("x-cloud-capability-schema-hash"),
        context: {
          actor: resourceAuthority.actor,
          accessSubject: resourceAuthority.accessSubject,
          user: null,
          requestId: "target-wire",
          locale: "en",
          origin: "http" as const,
          signal: request.signal,
        },
      };
      const result = String(url).endsWith("/review")
        ? await reviewCompiledCapability(invocation)
        : await invokeCompiledCapability({ ...invocation, kind: "action" });
      return result.ok ? Response.json(result.data) : Response.json(result.error, { status: result.error.status });
    },
  });
  for (const suffix of ["/review", ""]) {
    const response = await routes.request(`/capabilities/v1/actions/demo/move${suffix}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(
      suffix ? { message: "Move from source to destination." } : { data: { from: "source", to: "destination" } },
    );
  }
  expect(calls).toEqual([body, body]);
  const invalid = await routes.request("/capabilities/v1/actions/demo/move", {
    method: "POST",
    body: JSON.stringify({ ...body, target: { type: "other.folder", id: "source" } }),
  });
  expect(invalid.status).toBe(400);
  expect(calls).toHaveLength(2);
  const parentInvocation: CloudInvocationClaims = {
    iss: "https://cloud.example.test",
    aud: "app:demo",
    token_use: "invocation",
    sub: "11111111-1111-4111-8111-111111111111",
    principal_type: "service_account",
    access_subject_type: "service_account",
    access_subject_id: "11111111-1111-4111-8111-111111111111",
    act: { sub: "app:core" },
    credential_kind: "mandate",
    mandate_id: "22222222-2222-4222-8222-222222222222",
    mandate_revision: 1,
    scopes: ["read", "write"],
    op: "capability.action:move",
    schema_hash: app.manifest.actions[0]!.schemaHash,
    ver: 2,
    jti: "33333333-3333-4333-8333-333333333333",
    iat: 1793404800,
    nbf: 1793404800,
    exp: 1793404860,
  };
  for (const targetId of ["source", "other"]) {
    for (const source of ["direct", "parent"] as const) {
      for (const review of [true, false]) {
        const response = await dispatchCapability({
          request: new Request("http://cloud.test/api/capabilities"),
          origin: "app",
          kind: "actions",
          appId: "demo",
          capabilityId: "move",
          ...body,
          target: { type: "demo.folder", id: targetId },
          review,
          authority: resourceAuthority,
          ...(source === "direct"
            ? { mandate: { mandateId: "11111111-1111-4111-8111-111111111111", mandateRevision: 1, ownerAppId: "core" } }
            : { parentInvocation }),
          dependencies: {
            getCapability: async () => app,
            withMandateIssueAuthority: async () => fail(err.forbidden("Mandate policy does not allow this operation")),
            fetch: async () => {
              throw new Error("Must not forward");
            },
          },
        });
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: source === "direct" ? "MANDATE_FORBIDDEN" : "MANDATE_POLICY_DENIED" });
      }
    }
  }
});

test("invocation issuance preserves temporary app unavailability without calling the provider", async () => {
  const { AppAccessUnavailableError } = await import("../services/app-access");
  const fetch = mock(async () => Response.json({ data: { id: "one" } }));
  const response = await queryDispatch({
    getCapability: async () => entry(),
    signInvocation: async () => {
      throw new AppAccessUnavailableError(summary(entry()));
    },
    fetch,
  });
  expect(response.status).toBe(503);
  expect(response.headers.get("retry-after")).toBe("1");
  expect(await response.json()).toMatchObject({ code: "app_access_unavailable", app: "demo" });
  expect(fetch).not.toHaveBeenCalled();
});

test("Command resolution preserves temporary app unavailability", async () => {
  const access = await import("../services/app-access");
  const check = spyOn(access, "canUseApp").mockRejectedValue(new access.AppAccessUnavailableError(summary(entry())));
  const routes = buildCapabilityRoutes({ authenticate, listApps: async () => [summary(entry())] });
  try {
    const response = await routes.request("/capabilities/v1/commands/demo/compose", {
      method: "POST",
      body: JSON.stringify({ input: {} }),
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(await response.json()).toMatchObject({ code: "app_access_unavailable", app: "demo" });
  } finally {
    check.mockRestore();
  }
});

test.each(["all pages", "call limit"])("generated Code queries walk envelope cursors (%s)", async (mode) => {
  const now = new Date("2026-11-08T12:00:00Z");
  setSystemTime(now);
  const claims: runTokens.CodeRunTokenClaims = {
    ver: 1,
    token_use: "code_run",
    iss: "https://cloud.example",
    aud: "cloud-code-bridge",
    iat: now.getTime() / 1000,
    nbf: now.getTime() / 1000,
    exp: now.getTime() / 1000 + 300,
    codeId: "c_fixture",
    versionId: "11111111-1111-4111-8111-111111111111",
    runId: "22222222-2222-4222-8222-222222222222",
    generation: 1,
    mandateId: "33333333-3333-4333-8333-333333333333",
    mandateRevision: 1,
    entrypoint: "weekly",
    bundleHash: "a".repeat(64),
  };
  const auth = spyOn(appRequests, "authenticateSignedAppRequest").mockResolvedValue({
    appId: "runner",
    serviceAccountId: claims.mandateId,
    credentialId: claims.mandateId,
    scope: "identity:invoke",
  });
  const token = spyOn(runTokens, "verifyCodeRunToken").mockResolvedValue(claims);
  const paginated = compileCapabilities(
    "demo",
    defineCapabilities({
      protocolVersion: 3,
      queries: {
        list: {
          title: "List",
          description: "List fictional items.",
          openWorld: false,
          input: z.object({ cursor: z.string().optional().describe("Opaque next-page cursor.") }).strict(),
          data: z.array(z.string()),
          run: () => ok({ data: [] }),
        },
      },
    }),
  );
  let admitted = 0;
  const limit = 3;
  const endless = mode === "call limit";
  const inputs: unknown[] = [];
  const route = createCodeRunnerCallRoutes({
    ownOrigins: async () => [],
    host: {
      async withCall(_call, execute) {
        if (admitted >= limit) throw new CodeBridgeRefusal("code_call_limit");
        admitted++;
        return execute({
          mandateId: claims.mandateId,
          mandateRevision: 1,
          ownerAppId: "core",
          withMandateIssueAuthority: async (input, use) =>
            ok(
              await use({
                mandateId: claims.mandateId,
                mandateRevision: 1,
                ownerAppId: "core",
                subject: { type: "user", id: claims.versionId },
                personId: claims.versionId,
                workloadType: "code.version",
                workloadId: claims.versionId,
                targetAppId: input.targetAppId,
                operation: input.operation,
                policy: { version: 1, apps: ["demo"], operations: ["capability.query:list"], actions: "deny" },
              }),
            ),
        });
      },
    },
    dispatch: {
      getCapability: async () => ({ ...entry(), manifest: paginated.manifest }),
      withActiveSigner,
      signInvocation: signInvocationToken,
      fetch: async (_url, init) => {
        const { input } = z.object({ input: z.object({ cursor: z.string().optional() }) }).parse(JSON.parse(String(init?.body)));
        inputs.push(input);
        const pages = [
          { cursor: undefined, data: ["one", "two"], page: { hasMore: true, nextCursor: "opaque:two" } },
          { cursor: "opaque:two", data: ["three", "four"], page: { hasMore: true, nextCursor: "opaque:three" } },
          { cursor: "opaque:three", data: ["five"], page: { hasMore: false } },
        ];
        const page = endless ? pages[0]! : pages.find((page) => page.cursor === input.cursor);
        if (!page) throw new Error("Unexpected cursor after the final page");
        return Response.json({ data: page.data, page: page.page });
      },
    },
  });
  try {
    const sdk = generateCodeSdk([paginated.manifest], { mode: "code_run" });
    const loaded = await import(`data:text/javascript;base64,${Buffer.from(`${sdk.runtime}\n// ${mode}`).toString("base64")}`);
    loaded.__codeSdk.bind({
      async call(operation: string, input: CodeSdkInvocation) {
        const response = await route.request(RUNNER_PATHS.call, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ runId: claims.runId, generation: 1, token: "fixture", operation, input }),
        });
        const result = RunnerCallResponseSchema.parse(await response.json());
        if (!result.ok) throw new Error(result.error.code);
        return result.data;
      },
    });
    const list = loaded.demo.list;
    const walk = async () => {
      let cursor: string | undefined;
      const items: string[] = [];
      while (true) {
        const { data, page } = await list({ cursor });
        items.push(...data);
        if (!page?.hasMore) return items;
        cursor = page.nextCursor;
      }
    };
    if (endless) {
      await expect(walk()).rejects.toThrow("code_call_limit");
      expect(inputs).toEqual([{}, { cursor: "opaque:two" }, { cursor: "opaque:two" }]);
    } else {
      const items = await walk();
      expect(items).toEqual(["one", "two", "three", "four", "five"]);
      expect(new Set(items).size).toBe(items.length);
      expect(inputs).toEqual([{}, { cursor: "opaque:two" }, { cursor: "opaque:three" }]);
    }
    expect(admitted).toBe(limit);
    expect(inputs).toHaveLength(limit);
  } finally {
    token.mockRestore();
    auth.mockRestore();
    setSystemTime();
  }
});

test("local Core refusal status reaches the SDK independently of transport status", async () => {
  const now = new Date("2026-11-03T12:00:00Z");
  setSystemTime(now);
  const claims: runTokens.CodeRunTokenClaims = {
    ver: 1,
    token_use: "code_run",
    iss: "https://cloud.example",
    aud: "cloud-code-bridge",
    iat: now.getTime() / 1000,
    nbf: now.getTime() / 1000,
    exp: now.getTime() / 1000 + 300,
    codeId: "c_fixture",
    versionId: "11111111-1111-4111-8111-111111111111",
    runId: "22222222-2222-4222-8222-222222222222",
    generation: 1,
    mandateId: "33333333-3333-4333-8333-333333333333",
    mandateRevision: 1,
    entrypoint: "weekly",
    bundleHash: "a".repeat(64),
  };
  const auth = spyOn(appRequests, "authenticateSignedAppRequest").mockResolvedValue({
    appId: "runner",
    serviceAccountId: claims.mandateId,
    credentialId: claims.mandateId,
    scope: "identity:invoke",
  });
  const token = spyOn(runTokens, "verifyCodeRunToken").mockResolvedValue(claims);
  try {
    for (const [code, status] of [
      ["code_policy_never", 403],
      ["code_approval_required", 403],
      ["code_unattended_forbidden", 403],
      ["code_access_removed", 403],
      ["code_rate_limited", 429],
      ["code_wall_clock_limit", 429],
      ["code_operation_not_found", 404],
      ["code_ai_budget_reserved", 409],
      ["code_bridge_unavailable", 503],
    ] as const) {
      const route = createCodeRunnerCallRoutes({
        ownOrigins: async () => [],
        host: {
          async withCall() {
            throw new CodeBridgeRefusal(code);
          },
        },
        dispatch: { getCapability: async () => entry() },
      });
      const response = await route.request(RUNNER_PATHS.call, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          runId: claims.runId,
          generation: 1,
          token: "fixture",
          operation: "demo.get",
          input: { call: { capability: "demo.get", target: null, refs: {}, input: { id: "one" } }, metadata: {} },
        }),
      });
      expect(response.status).toBe(200);
      expect(RunnerCallResponseSchema.parse(await response.json())).toEqual({ ok: false, error: { code, status } });
    }
  } finally {
    token.mockRestore();
    auth.mockRestore();
  }
});

test("Code gets a code of its own for an app built with another protocol version", async () => {
  const claims: runTokens.CodeRunTokenClaims = {
    ver: 1,
    token_use: "code_run",
    iss: "https://cloud.example",
    aud: "cloud-code-bridge",
    iat: 1,
    nbf: 1,
    exp: 4_000_000_000,
    codeId: "c_fixture",
    versionId: "11111111-1111-4111-8111-111111111111",
    runId: "22222222-2222-4222-8222-222222222222",
    generation: 1,
    mandateId: "33333333-3333-4333-8333-333333333333",
    mandateRevision: 1,
    entrypoint: "weekly",
    bundleHash: "a".repeat(64),
  };
  const auth = spyOn(appRequests, "authenticateSignedAppRequest").mockResolvedValue({
    appId: "runner",
    serviceAccountId: claims.mandateId,
    credentialId: claims.mandateId,
    scope: "identity:invoke",
  });
  const token = spyOn(runTokens, "verifyCodeRunToken").mockResolvedValue(claims);
  const kinds: string[] = [];
  try {
    const route = createCodeRunnerCallRoutes({
      ownOrigins: async () => [],
      host: {
        withCall: (call, execute) => {
          kinds.push(call.kind);
          return execute({
            mandateId: claims.mandateId,
            mandateRevision: 1,
            ownerAppId: "core",
            withMandateIssueAuthority: async () => {
              throw new Error("No call may be issued");
            },
          });
        },
      },
      dispatch: {
        getCapability: async () => null,
        getApp: async () => ({ ...summary(entry()), invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION - 1 }),
      },
    });
    const response = await route.request(RUNNER_PATHS.call, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        runId: claims.runId,
        generation: 1,
        token: "fixture",
        operation: "demo.get",
        input: { call: { capability: "demo.get", target: null, refs: {}, input: { id: "one" } }, metadata: {} },
      }),
    });
    expect(RunnerCallResponseSchema.parse(await response.json())).toEqual({
      ok: false,
      error: { code: "app_update_required", status: 503 },
    });
    // A Query has no effect, so the run can be tried again.
    expect(kinds).toEqual(["query"]);
  } finally {
    token.mockRestore();
    auth.mockRestore();
  }
});

test("target HTTP statuses survive runner dispatch and Code page data without payload", async () => {
  const now = new Date("2026-11-03T12:00:00Z");
  setSystemTime(now);
  const claims: runTokens.CodeRunTokenClaims = {
    ver: 1,
    token_use: "code_run",
    iss: "https://cloud.example",
    aud: "cloud-code-bridge",
    iat: now.getTime() / 1000,
    nbf: now.getTime() / 1000,
    exp: now.getTime() / 1000 + 300,
    codeId: "c_fixture",
    versionId: "11111111-1111-4111-8111-111111111111",
    runId: "22222222-2222-4222-8222-222222222222",
    generation: 1,
    mandateId: "33333333-3333-4333-8333-333333333333",
    mandateRevision: 1,
    entrypoint: "weekly",
    bundleHash: "a".repeat(64),
  };
  const auth = spyOn(appRequests, "authenticateSignedAppRequest").mockResolvedValue({
    appId: "runner",
    serviceAccountId: claims.mandateId,
    credentialId: claims.mandateId,
    scope: "identity:invoke",
  });
  const token = spyOn(runTokens, "verifyCodeRunToken").mockResolvedValue(claims);
  try {
    // requireSpaceUuid uses err.notFound("Space"); spaceNotFound is its translation key, not its code.
    for (const failure of [
      err.notFound("Space"),
      err.forbidden("Access denied"),
      err.internal("Unavailable"),
      { code: "accessRefused", message: "Zugriff fehlt", status: 404 },
      { code: "ACCESS_LOOKUP_FAILED", message: "Lookup failed", status: 500 },
    ]) {
      for (const capabilityId of failure.status < 500 ? ["get", "rename"] : ["get"]) {
        const operation = `demo.${capabilityId}`;
        const input = capabilityId === "get" ? { id: "one" } : { id: "one", name: "New name" };
        let stored: RunnerCallResponse | undefined;
        let originalFailure: unknown;
        let fetched = false;
        const route = createCodeRunnerCallRoutes({
          ownOrigins: async () => [],
          host: {
            async withCall(call, execute) {
              const response = await execute({
                onFailure: (error) => {
                  originalFailure = error;
                },
                mandateId: claims.mandateId,
                mandateRevision: 1,
                ownerAppId: "core",
                withMandateIssueAuthority: async (input, use) =>
                  ok(
                    await use({
                      mandateId: claims.mandateId,
                      mandateRevision: 1,
                      ownerAppId: "core",
                      subject: { type: "user", id: claims.versionId },
                      personId: claims.versionId,
                      workloadType: "code.version",
                      workloadId: claims.versionId,
                      targetAppId: input.targetAppId,
                      operation: input.operation,
                      policy: { version: 1, apps: ["demo"], operations: ["capability.query:get"], actions: "deny" },
                    }),
                  ),
              });
              // The real Core host validates this exact schema before finishCodeCall stores it.
              stored = RunnerCallResponseSchema.parse(await response.clone().json());
              expect(call.call.capability).toBe(operation);
              return response;
            },
          },
          dispatch: {
            getCapability: async () => entry(),
            withActiveSigner,
            signInvocation: signInvocationToken,
            fetch: async () => {
              fetched = true;
              return Response.json(
                { code: failure.code, message: failure.message, details: { payload: "private" } },
                { status: failure.status },
              );
            },
          },
        });
        const response = await route.request(RUNNER_PATHS.call, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            runId: claims.runId,
            generation: 1,
            token: "fixture",
            operation,
            input: { call: { capability: operation, target: null, refs: {}, input }, metadata: {} },
          }),
        });
        expect(response.status).toBe(200);
        expect(fetched).toBe(true);
        expect(stored).toEqual({ ok: false, error: { code: failure.code.toLowerCase(), status: failure.status } });
        // Core can settle AI usage from the original error; runner/page errors remain payload-free.
        expect(originalFailure).toEqual({ code: failure.code, message: failure.message, details: { payload: "private" } });
        let pageResult = stored;
        let pageKind: string | undefined = failure.status === 403 || failure.status === 404 ? "target_refused" : "bridge";
        const invoke: CodePageInvoke = async (_invocation, schema) => ({
          ok: true,
          data: capabilityResultSchema(schema).parse({
            data: {
              run: {
                id: claims.runId,
                versionId: claims.versionId,
                trigger: "schedule",
                entrypoint: "weekly",
                state: "failed",
                outcome: "failed",
                createdAt: now.toISOString(),
                startedAt: null,
                endedAt: null,
              },
              contents: {
                input: null,
                inputChunked: false,
                content: null,
                nextCursor: null,
                calls: [
                  {
                    ordinal: 1,
                    kind: capabilityId === "get" ? "query" : "action",
                    capability: operation,
                    call: null,
                    result: pageResult,
                    state: "failed",
                    // Core's call contract (`CodeCallSchema`) always carries when the call began.
                    startedAt: now.toISOString(),
                    ...(pageKind ? { refusalKind: pageKind } : {}),
                  },
                ],
              },
            },
          }),
        });
        const page = await loadCodeRunCalls(invoke, claims.codeId, claims.runId, 0, 1);
        expect(page?.calls[0]?.refusal).toBe(pageKind as never);
        // Without the bridge's classification the page never guesses from a status or a code in the result.
        pageResult = { ok: false, error: { code: "not_found", status: 404 } };
        pageKind = undefined;
        expect((await loadCodeRunCalls(invoke, claims.codeId, claims.runId, 0, 1))?.calls[0]?.refusal).toBeNull();
      }
    }
  } finally {
    auth.mockRestore();
    token.mockRestore();
    setSystemTime();
  }
});

test("a retained result of view level 2 reaches a caller of level 1 as words, without a second call or another key", async () => {
  const stored = {
    data: { id: "one", name: "Two" },
    view: { version: 1, blocks: [{ kind: "Status", items: [{ tone: "ok", text: "Renamed" }] }] },
  };
  const scopes: Parameters<typeof claimIdempotency>[] = [];
  claimIdempotency = async (...args) => {
    scopes.push(args);
    return { state: "replay", status: 200, body: structuredClone(stored) };
  };
  const capability = entry();
  capability.manifest.actions[0] = { ...capability.manifest.actions[0]!, idempotency: "required" };
  const replay = async (level?: string) => {
    const response = await dispatchCapability({
      origin: "http",
      appId: "demo",
      capabilityId: "rename",
      kind: "actions",
      request: new Request("https://cloud.example.test/action", {
        method: "POST",
        headers: { "idempotency-key": "result", ...(level === undefined ? {} : { "x-cloud-view-level": level }) },
      }),
      input: { id: "one", name: "Two" },
      dependencies: {
        getCapability: async () => capability,
        fetch: async () => {
          throw new Error("A retained result is not called again");
        },
      },
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  try {
    expect(await replay("2")).toEqual(stored);
    expect(await replay()).toEqual({ data: stored.data, view: { version: 1, blocks: [{ kind: "Text", text: "Renamed" }] } });
    expect(scopes[1]).toEqual(scopes[0]!);
  } finally {
    claimIdempotency = async () => ({ state: "claimed" });
  }
});

test.each(["ai.chat.send"])("%s and business-key Actions share one cross-run idempotency scope", async (chatCapability) => {
  const scopes: Parameters<typeof claimIdempotency>[0][] = [];
  claimIdempotency = async (scope) => {
    scopes.push(scope);
    return { state: "claimed" };
  };
  const call = async (workloadRun?: string, delivery = true) => {
    const appId = delivery ? "core" : "demo";
    const capabilityId = delivery ? chatCapability : "rename";
    const capability = entry(appId);
    capability.manifest.actions[0] = { ...capability.manifest.actions[0]!, localId: capabilityId, idempotency: "required" };
    const response = await dispatchCapability({
      origin: "app",
      appId,
      capabilityId,
      kind: "actions",
      codeRun: true,
      workloadRun,
      request: new Request("https://cloud.example.test/action", { method: "POST", headers: { "idempotency-key": "result" } }),
      input: { id: "one", name: "Two" },
      dependencies: {
        getCapability: async () => capability,
        fetch: async (_url, init) => {
          expect(new Headers(init?.headers).get("idempotency-key")).toBe("result");
          return Response.json({ data: { id: "one", name: "Two" } });
        },
      },
    });
    expect(response.status).toBe(200);
  };
  try {
    await call("run-1");
    await call("run-1");
    await call("run-2");
    await call();
    await call("run-1", false);
    await call("run-2", false);
    expect(scopes).toHaveLength(6);
    expect(scopes[0]).toEqual(scopes[1]);
    expect(scopes[0]).toEqual(scopes[2]);
    expect(scopes[0]).toEqual(scopes[3]);
    expect(scopes[4]).toEqual(scopes[5]);
    expect(scopes.every((scope) => scope.keyHash === scopes[0]?.keyHash)).toBeTrue();
  } finally {
    claimIdempotency = async () => ({ state: "claimed" });
  }
});

test.each(["code_file_unavailable", "code_input_limit"])("stream sealing refusal %s stays a retry-safe 503", async (code) => {
  const provider = compileCapabilities(
    "demo",
    defineCapabilities({
      protocolVersion: 3,
      queries: {
        content: {
          title: "Read content",
          description: "Read bytes",
          input: z.object({}).strict(),
          data: z.object({}),
          openWorld: false,
          stream: { direction: "read", maxBytes: 3, read: async () => new Response("abc") },
          run: () => ok({ data: {} }),
        },
      },
    }),
  );
  const seal = spyOn(capabilityStreams, "sealCapabilityStream").mockRejectedValueOnce(new CodeBridgeRefusal(code));
  try {
    const result = await dispatchCapability({
      request: new Request("http://cloud.test/api/capabilities/v1/queries/demo/content"),
      kind: "queries",
      appId: "demo",
      capabilityId: "content",
      input: {},
      origin: "http",
      dependencies: {
        getCapability: async () => ({ ...entry(), manifest: provider.manifest }),
        fetch: async () =>
          Response.json({
            data: {},
            stream: {
              id: "source",
              direction: "read",
              mediaType: "text/plain",
              size: 3,
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
            },
          }),
      },
    });
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({ code, details: { retrySafe: true } });
  } finally {
    seal.mockRestore();
  }
});
