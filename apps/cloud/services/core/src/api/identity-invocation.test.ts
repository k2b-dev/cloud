import { describe, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CapabilityRegistryEntry } from "@k2b/cloud/contracts/registry";
import type { AuthContext } from "@k2b/cloud/server";
import { requireAppAccess } from "@k2b/cloud/server/middleware/app-access";
import type { withActiveIdentitySigner } from "@k2b/cloud/services/identity";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "@k2b/cloud/services/identity";
import { err, fail, ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { generateKeyPair } from "jose";
import { z } from "zod";
import { useUnitClients } from "../../../../../../scripts/fixtures/unit-clients";
import { app } from "../config";
import { createIdentityInvocationRoutes } from "./identity-invocation";

useUnitClients();

const mandateId = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";
const serviceAccountId = "33333333-3333-4333-8333-333333333333";
const workloadToken = "cld_aaaaaaaaaaaaaaaaaaaaaaaa_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

const schemaHash = "a".repeat(64);
const inputSchema = z.toJSONSchema(z.object({ id: z.string() }).strict()) as Record<string, unknown>;
const dataSchema = z.toJSONSchema(z.object({ id: z.string() }).strict()) as Record<string, unknown>;

const registryEntry: CapabilityRegistryEntry = {
  appId: "spaces",
  appName: "Spaces",
  appIcon: "ti ti-box",
  appDescription: "Spaces app",
  endpoint: "http://spaces:3000/api/_internal/capabilities/v1",
  manifest: {
    protocolVersion: 3,
    appId: "spaces",
    manifestHash: "b".repeat(64),
    types: [],
    queries: [
      {
        localId: "get",
        title: "Get item",
        description: "Get one item.",
        inputSchema,
        dataSchema,
        schemaHash,
        openWorld: false,
      },
    ],
    actions: [],
    commands: [],
  },
};

/** The application that is called, as it registers itself. */
const getApp = async (id: string) => ({
  id,
  name: id,
  description: "",
  icon: "",
  routes: [],
  baseUrl: `http://${id}:3000`,
  invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
});

const request = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://core.test/invoke", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${workloadToken}`,
      "Content-Type": "application/json",
      "X-Cloud-App-Id": "mail",
      ...headers,
    },
    body: JSON.stringify(body),
  });

const invocation = (extra: Record<string, unknown> = {}) => ({
  kind: "query",
  targetApp: "spaces",
  capabilityId: "get",
  input: { id: "one" },
  mandateId,
  mandateRevision: 3,
  metadata: { requestId: "request-7", traceparent: "00-trace", locale: "de" },
  ...extra,
});

const authenticateWorkload = async (input: { token: string | null | undefined; appId: string; scope: "identity:invoke" }) => {
  expect(input).toEqual({ token: workloadToken, appId: "mail", scope: "identity:invoke" });
  return { appId: "mail", serviceAccountId, credentialId: serviceAccountId, scope: "identity:invoke" as const };
};

let signerKey: CryptoKey | undefined;
const withActiveSigner: typeof withActiveIdentitySigner = async (_purpose, callback) => {
  signerKey ??= (await generateKeyPair("RS256")).privateKey;
  return callback(
    {
      kid: "44444444-4444-4444-8444-444444444444",
      key: signerKey,
      signUntil: new Date(Date.now() + 60_000),
      issuer: "https://cloud.example.test",
    },
    sql,
  );
};

describe("identity invocation broker", () => {
  test("keeps the invocation JWT on the Core-to-target hop", async () => {
    const targetRequests: Request[] = [];
    let signed: Record<string, unknown> | null = null;
    const routes = createIdentityInvocationRoutes({
      authenticateWorkload,
      dispatchDependencies: {
        getCapability: async () => registryEntry,
        getApp,
        withActiveSigner,
        withMandateIssueAuthority: async (input, use) => {
          expect(input).toMatchObject({
            mandateId,
            expectedRevision: 3,
            ownerAppId: "mail",
            targetAppId: "spaces",
            operation: "capability.query:get",
            input: { id: "one" },
            requestId: "request-7",
          });
          return ok(
            await use({
              mandateId,
              mandateRevision: 3,
              subject: { type: "user", id: userId },
              personId: userId,
              ownerAppId: "mail",
              workloadType: "incoming.automation",
              workloadId: "rule-17",
              targetAppId: "spaces",
              operation: "capability.query:get",
              policy: { version: 1, apps: ["spaces"], operations: ["capability.query:get"], actions: "deny" },
            }),
          );
        },
        signInvocation: async (input) => {
          signed = input;
          return { token: "target-only-invocation", kid: "44444444-4444-4444-8444-444444444444", claims: {} as never };
        },
        fetch: async (input, init) => {
          targetRequests.push(input instanceof Request ? input : new Request(input, init));
          return Response.json({ data: { id: "one" } }, { headers: { "x-cloud-workload-auth": "required" } });
        },
      },
    });

    const response = await routes.request(request(invocation()));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-cloud-workload-auth")).toBeNull();
    const body = await response.json();
    expect(body).toEqual({ data: { id: "one" } });
    expect(JSON.stringify(body)).not.toContain("target-only-invocation");
    expect(signed).toMatchObject({
      targetAppId: "spaces",
      callingAppId: "mail",
      operation: "capability.query:get",
      schemaHash,
      requestId: "request-7",
      authority: {
        sub: userId,
        credential_kind: "mandate",
        mandate_id: mandateId,
        mandate_revision: 3,
      },
    });
    const targetRequest = targetRequests[0];
    expect(targetRequest?.url).toBe("http://spaces:3000/api/_internal/capabilities/v1/queries/get");
    expect(targetRequest?.headers.get("authorization")).toBe("Bearer target-only-invocation");
    expect(targetRequest?.headers.get("authorization")).not.toContain(workloadToken);
    expect(targetRequest?.headers.get("x-cloud-capability-schema-hash")).toBe(schemaHash);
    expect(targetRequest?.headers.get("x-cloud-locale")).toBe("de");
  });

  test("passes actual inputs and live action approval mode to mandate enforcement before target effects", async () => {
    for (const approval of ["none", "rememberable", undefined] as const) {
      let checked = false;
      let dispatched = false;
      const routes = createIdentityInvocationRoutes({
        authenticateWorkload,
        dispatchDependencies: {
          getCapability: async () => ({
            ...registryEntry,
            manifest: {
              ...registryEntry.manifest,
              actions: [{ ...registryEntry.manifest.queries[0]!, destructive: false, idempotency: "none", approval }],
            },
          }),
          getApp,
          withActiveSigner,
          withMandateIssueAuthority: async (input) => {
            checked = true;
            expect(input).toMatchObject({
              input: { id: "one" },
              capabilityApproval: approval ?? "always",
              operation: "capability.action.run:get",
            });
            return fail(err.forbidden("Grant denied"));
          },
          fetch: async () => {
            dispatched = true;
            return Response.json({ data: { id: "one" } });
          },
        },
      });
      const response = await routes.request(request(invocation({ kind: "action" })));
      expect(response.status).toBe(403);
      expect(checked).toBe(true);
      expect(dispatched).toBe(false);
    }
  });

  test("rejects caller-supplied schema or authority fields", async () => {
    let dispatched = false;
    const routes = createIdentityInvocationRoutes({
      authenticateWorkload,
      dispatchDependencies: {
        getCapability: async () => {
          dispatched = true;
          return registryEntry;
        },
      },
    });
    const response = await routes.request(
      request(invocation({ schemaHash: "a".repeat(64), scopes: ["admin"], actor: { sub: userId }, actionApproval: "approved" })),
    );
    expect(response.status).toBe(400);
    expect(dispatched).toBe(false);

    const { input: _input, ...withoutInput } = invocation();
    const missingInput = await routes.request(request(withoutInput));
    expect(missingInput.status).toBe(400);
    expect(dispatched).toBe(false);
  });

  test("rejects invalid credentials before dispatch", async () => {
    let dispatched = false;
    const routes = createIdentityInvocationRoutes({
      authenticateWorkload: async () => null,
      dispatchDependencies: {
        getCapability: async () => {
          dispatched = true;
          return registryEntry;
        },
      },
    });
    const response = await routes.request(request(invocation()));
    expect(response.status).toBe(401);
    expect(dispatched).toBe(false);
  });

  test("returns bounded mandate denial instead of a token", async () => {
    const routes = createIdentityInvocationRoutes({
      authenticateWorkload,
      dispatchDependencies: {
        getCapability: async () => registryEntry,
        getApp,
        withActiveSigner,
        withMandateIssueAuthority: async () => fail(err.forbidden("Mandate is revoked")),
      },
    });
    const response = await routes.request(request(invocation()));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      code: "MANDATE_FORBIDDEN",
      message: "Mandate does not authorize this capability invocation",
    });
  });

  test("rejects an unauthenticated workload without an issuance switch", async () => {
    const routes = createIdentityInvocationRoutes({ authenticateWorkload: async () => null });
    const rejected = await routes.request(request(invocation()));
    expect(rejected.status).toBe(401);
    expect(rejected.headers.get("x-cloud-workload-auth")).toBe("required");
  });
});

test("mandate invocation keeps its socket raised through dispatch and restores it on failure", async () => {
  const calls: number[] = [];
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const routes = createIdentityInvocationRoutes({
    authenticateWorkload,
    dispatchDependencies: {
      getCapability: async () => {
        entered.resolve();
        await release.promise;
        throw new Error("registry unavailable");
      },
    },
  });
  const pending = routes.fetch(request(invocation()), { timeout: (_request: Request, seconds: number) => calls.push(seconds) });
  try {
    await entered.promise;
    expect(calls).toEqual([55]);
  } finally {
    release.resolve();
  }
  expect((await pending).status).toBe(503);
  expect(calls).toEqual([55, 10]);
});

test("Core's actual entry policy lets the child broker authenticate its own invocation", async () => {
  const server = new Hono<AuthContext>()
    .use(
      "*",
      requireAppAccess(app.meta, async (_c, message) => new Response(message, { status: 403 })),
    )
    .route("/api/_internal/identity/v1", createIdentityInvocationRoutes());
  const response = await server.request("http://core.test/api/_internal/identity/v1/invoke-child", { method: "POST" });
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ code: "FORBIDDEN" });
  expect((await server.request("http://core.test/api/_internal/identity/v1/invoke-child/other", { method: "POST" })).status).toBe(401);
});

test("app queries use workload identity without a mandate, while other targets and undeclared callers fail", async () => {
  let forwarded = 0;
  let appOnly = true;
  let admitted = true;
  const routes = createIdentityInvocationRoutes({
    authenticateWorkload,
    dispatchDependencies: {
      getCapability: async () => ({
        ...registryEntry,
        manifest: {
          ...registryEntry.manifest,
          queries: registryEntry.manifest.queries.map((query) => ({ ...query, ...(appOnly ? { appOnly: true as const } : {}) })),
        },
      }),
      getApp: async (id) => ({ ...(await getApp(id)), platformPermissions: admitted ? ["resources:readers"] : [] }),
      checkAppQueryRate: async () => ({ limited: false }),
      withActiveSigner,
      fetch: async (url, init) => {
        forwarded++;
        expect(String(url)).toContain("/app-queries/get");
        expect(new Headers(init?.headers).get("authorization")).not.toContain(workloadToken);
        return Response.json({ data: { id: "one" } });
      },
    },
  });
  const { mandateId: _mandate, mandateRevision: _revision, ...appQuery } = invocation();
  expect((await routes.request(request(appQuery))).status).toBe(200);
  expect(forwarded).toBe(1);
  expect((await routes.request(request({ ...appQuery, mandateId }))).status).toBe(400);
  expect((await routes.request(request({ ...appQuery, mandateRevision: 3 }))).status).toBe(400);
  expect((await routes.request(request({ ...appQuery, actor: { kind: "user", userId } }))).status).toBe(400);
  admitted = false;
  const denied = await routes.request(request(appQuery));
  expect(denied.status).toBe(403);
  expect(await denied.json()).toMatchObject({ code: "APP_QUERY_NOT_ADMITTED" });
  admitted = true;
  appOnly = false;
  expect((await routes.request(request(appQuery))).status).toBe(403);
  expect(forwarded).toBe(1);
});

test("app-owned capability authority never accepts a legacy service-account workload token", async () => {
  const routes = createIdentityInvocationRoutes({
    authenticateWorkload,
    dispatchDependencies: {
      getCapability: async () => {
        throw new Error("Unsigned app authority must not reach dispatch");
      },
    },
  });
  const response = await routes.request(
    request({ appCaller: true, kind: "query", targetApp: "core", capabilityId: "address.autocomplete", input: { text: "Orleans" } }),
  );
  expect(response.status).toBe(401);
});
