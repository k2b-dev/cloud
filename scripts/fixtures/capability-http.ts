import { type Context, Hono } from "hono";
import {
  compileCapabilities,
  invokeCompiledCapability,
  reviewCompiledCapability,
  serializeCapabilityProviderResult,
} from "../../packages/cloud/src/_internal/capabilities";
import { invokeCapabilityStream } from "../../packages/cloud/src/_internal/capability-streams";
import { createCapabilityRoutes } from "../../packages/cloud/src/api/capabilities";
import {
  type CapabilityDefinitions,
  type CapabilityExecutionContext,
  CapabilityInvocationBodySchema,
} from "../../packages/cloud/src/contracts/capabilities";
import type { AuthContext } from "../../packages/cloud/src/server";
import { auth } from "../../packages/cloud/src/server/middleware/auth";
import { requireInvocation } from "../../packages/cloud/src/server/middleware/invocation";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "../../packages/cloud/src/services/identity/constants";
import { capabilityInvocationOperation } from "../../packages/cloud/src/services/identity/invocation-operations";

/** Real HTTP dispatch, signed invocation admission and compiled provider execution, without a listening socket. */
export const capabilityHttp = (appId: string, definitions: CapabilityDefinitions) => {
  const compiled = compileCapabilities(appId, definitions);
  const provider = new Hono<AuthContext>();
  for (const kind of ["actions", "queries"] as const) {
    const signIn = kind === "queries" ? auth.readOnly : auth.requireOAuthScope("write", "admin");
    const invocationFor = (review: boolean) =>
      requireInvocation(
        (c) => ({
          targetAppId: appId,
          operation: capabilityInvocationOperation(kind, c.req.param("id") ?? "", review),
          schemaHash: compiled[kind].get(c.req.param("id") ?? "")?.manifest.schemaHash ?? null,
        }),
        { getApp: async () => ({ id: appId }) },
      );
    const invocation = invocationFor(false);
    const contextOf = (c: Context<AuthContext>): CapabilityExecutionContext => {
      const actor = c.get("actor");
      return {
        authority: auth.getAuthority(c),
        actor,
        accessSubject: c.get("accessSubject"),
        user: actor.kind === "user" ? actor.user : actor.delegatedUser,
        idempotencyKey: c.req.header("idempotency-key"),
        locale: "en",
        requestId: c.req.header("x-request-id") ?? crypto.randomUUID(),
        origin: "http",
        signal: c.req.raw.signal,
      };
    };
    provider.post(`/api/_internal/capabilities/v1/streams/${kind}/:id/:verb`, signIn, invocation, (c) =>
      invokeCapabilityStream({
        compiled,
        kind,
        localId: c.req.param("id") ?? "",
        verb: c.req.param("verb") ?? "",
        request: c.req.raw,
        context: contextOf(c),
      }),
    );
    provider.post(`/api/_internal/capabilities/v1/${kind}/:id`, signIn, invocation, async (c) => {
      const localId = c.req.param("id") ?? "";
      const result = await invokeCompiledCapability({
        compiled,
        kind: kind === "actions" ? "action" : "query",
        localId,
        ...CapabilityInvocationBodySchema.parse(await c.req.json()),
        expectedSchemaHash: c.req.header("x-cloud-capability-schema-hash") ?? null,
        context: contextOf(c),
      });
      const serialized = serializeCapabilityProviderResult(result, {
        nonIdempotentAction: kind === "actions" && compiled.actions.get(localId)?.manifest.idempotency === "none",
        locale: "en",
      });
      return new Response(serialized.body, { status: serialized.status, headers: { "content-type": "application/json" } });
    });
    if (kind === "actions")
      provider.post("/api/_internal/capabilities/v1/actions/:id/review", auth.readOnly, invocationFor(true), async (c) => {
        const result = await reviewCompiledCapability({
          compiled,
          localId: c.req.param("id") ?? "",
          ...CapabilityInvocationBodySchema.parse(await c.req.json()),
          expectedSchemaHash: c.req.header("x-cloud-capability-schema-hash") ?? null,
          context: contextOf(c),
        });
        const serialized = serializeCapabilityProviderResult(result, { review: true, locale: "en" });
        return new Response(serialized.body, { status: serialized.status, headers: { "content-type": "application/json" } });
      });
  }
  return new Hono().route(
    "/api",
    createCapabilityRoutes({
      getApp: async () => ({
        id: appId,
        name: appId,
        icon: "ti ti-box",
        description: "Fixture",
        baseUrl: "http://provider:3000",
        invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
        routes: [`/app/${appId}`],
      }),
      getCapability: async () => ({
        appId,
        appName: appId,
        appIcon: "ti ti-box",
        appDescription: "Fixture",
        endpoint: "http://provider:3000/api/_internal/capabilities/v1",
        manifest: compiled.manifest,
      }),
      fetch: async (input, init) => provider.fetch(new Request(input, init)),
    }),
  );
};
