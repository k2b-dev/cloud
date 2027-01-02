import { type Context, Hono } from "hono";
import { z } from "zod";
import { createAppQueryRoutes } from "../../packages/cloud/src/_internal/app-queries";
import { readBoundedJson } from "../../packages/cloud/src/_internal/bounded-json";
import {
  compileCapabilities,
  invokeCompiledCapability,
  reviewCompiledCapability,
  serializeCapabilityProviderResult,
} from "../../packages/cloud/src/_internal/capabilities";
import { invokeCapabilityStream } from "../../packages/cloud/src/_internal/capability-streams";
import { withCapabilityRequestTimeout } from "../../packages/cloud/src/_internal/capability-timeout";
import { createCodeOwnerRoutes } from "../../packages/cloud/src/_internal/code-owner";
import { appInstancePrefix, appInstanceRegistry, capabilityRegistry } from "../../packages/cloud/src/_internal/registry";
import { createAppWorkloadCredential } from "../../packages/cloud/src/_internal/workload-credential";
import { createNestedCapabilityQuery } from "../../packages/cloud/src/capabilities/nested";
import {
  CAPABILITY_MAX_REQUEST_BYTES,
  type CapabilityDefinitions,
  type CapabilityExecutionContext,
  CapabilityInvocationBodySchema,
  CapabilityManifestSchema,
} from "../../packages/cloud/src/contracts";
import { bindAppEvents } from "../../packages/cloud/src/events/app-events";
import { type AuthContext, auth, locale, requestCaller, requireInvocation } from "../../packages/cloud/src/server";
import { issueAppWorkloadCredential } from "../../packages/cloud/src/services/identity/workload-runtime";

/** Checked callable boundary for loading another app's fixture under its own tsconfig aliases. */
export const AcceptanceProviderSchema = z.object({
  manifest: CapabilityManifestSchema,
  publishManifest: z.function({ input: [], output: z.promise(z.void()) }).optional(),
  authority: z.function({ input: [z.instanceof(Request)], output: z.promise(z.instanceof(Response)) }),
  invoke: z.function({ input: [z.unknown()], output: z.promise(z.instanceof(Response)) }),
  fetch: z.function({ input: [z.instanceof(Request)], output: z.promise(z.instanceof(Response)) }).optional(),
  permission: z.function({ input: [z.unknown()], output: z.promise(z.enum(["none", "read", "write", "admin"])) }).optional(),
  grant: z.function({ input: [z.unknown()], output: z.promise(z.unknown()) }).optional(),
  revoke: z.function({ input: [z.unknown()], output: z.promise(z.unknown()) }).optional(),
  accessList: z.function({ input: [z.string()], output: z.promise(z.array(z.unknown())) }).optional(),
});
export type AcceptanceProvider = z.infer<typeof AcceptanceProviderSchema>;

/** Enroll a real disposable instance and use Core's normal workload issuer. */
export async function startAcceptanceAppWorkload(appId: string) {
  const instanceId = crypto.randomUUID().replaceAll("-", "").slice(0, 16);
  const key = `${appInstancePrefix(appId)}${instanceId}`;
  await appInstanceRegistry().upsert({ key, value: { appId, instanceId, hostname: "acceptance", startedAt: Date.now(), entries: {} } });
  const runtime = createAppWorkloadCredential({ appId, instanceId, request: issueAppWorkloadCredential });
  await runtime.start();
  return async () => {
    await runtime.stop();
    await appInstanceRegistry().delete({ key });
  };
}

/** Real compiled providers, callable in-process or over signed HTTP including binary transfer. */
export function acceptanceProvider(appId: string, definitions: CapabilityDefinitions) {
  const compiled = compileCapabilities(appId, definitions);
  bindAppEvents(appId, definitions, compiled);
  const authority = createCodeOwnerRoutes(appId, definitions);
  // Real signed HTTP endpoints, including stream transfer. The production compiler,
  // middleware and stream implementation keep ownership of validation and authority.
  const router = new Hono<AuthContext>();
  router.route("/api/_internal/capabilities/v1/code-owner", authority);
  router.route("/api/_internal/capabilities/v1/app-queries", createAppQueryRoutes(compiled));
  for (const kind of ["queries", "actions"] as const) {
    const authorize = (review = false) =>
      requireInvocation((c) => {
        const localId = c.req.param("capabilityId") ?? "";
        const operation = compiled[kind].get(localId);
        return operation
          ? {
              targetAppId: appId,
              operation: `capability.${kind === "queries" ? "query" : review ? "action.review" : "action.run"}:${localId}`,
              schemaHash: operation.manifest.schemaHash,
            }
          : null;
      });
    const context = (c: Context<AuthContext>): CapabilityExecutionContext => {
      const authority = auth.getAuthority(c);
      return {
        authority,
        query: createNestedCapabilityQuery(c.req.raw),
        actor: authority.actor,
        accessSubject: authority.accessSubject,
        user: requestCaller(authority).person,
        origin: "app",
        locale: locale.resolveLocale(c.req.raw.headers),
        requestId: c.req.header("x-request-id") ?? crypto.randomUUID(),
        signal: c.req.raw.signal,
        ...(c.req.header("idempotency-key") ? { idempotencyKey: c.req.header("idempotency-key")! } : {}),
      };
    };
    const invoke = async (c: Parameters<typeof context>[0], review = false) => {
      const raw = await readBoundedJson(c.req.raw, CAPABILITY_MAX_REQUEST_BYTES);
      const body = CapabilityInvocationBodySchema.safeParse(raw.ok ? raw.data : undefined);
      if (!body.success) return c.json({ code: "VALIDATION_FAILED" }, 400);
      const input = {
        compiled,
        localId: c.req.param("capabilityId")!,
        ...body.data,
        expectedSchemaHash: c.req.header("x-cloud-capability-schema-hash") ?? null,
        context: context(c),
      };
      const result = review
        ? await reviewCompiledCapability(input)
        : await invokeCompiledCapability({ ...input, kind: kind === "queries" ? "query" : "action" });
      const operation = kind === "actions" ? compiled.actions.get(input.localId) : undefined;
      const serialized = serializeCapabilityProviderResult(result, {
        review,
        nonIdempotentAction: kind === "actions" && operation?.manifest.idempotency === "none",
      });
      return new Response(serialized.body, { status: serialized.status, headers: { "content-type": "application/json" } });
    };
    const readScope = kind === "queries" ? auth.readOnly : auth.requireOAuthScope("write", "admin");
    const credentialScope = auth.requireOAuthScope(kind === "queries" ? "read" : "write", "admin");
    router.post(`/api/_internal/capabilities/v1/${kind}/:capabilityId`, readScope, authorize(), credentialScope, (c) =>
      withCapabilityRequestTimeout(c, kind === "queries" ? "query" : "action", () => invoke(c)),
    );
    if (kind === "actions")
      router.post(
        `/api/_internal/capabilities/v1/actions/:capabilityId/review`,
        auth.readOnly,
        authorize(true),
        auth.requireOAuthScope("read", "admin"),
        (c) => withCapabilityRequestTimeout(c, "review", () => invoke(c, true)),
      );
    router.post(`/api/_internal/capabilities/v1/streams/${kind}/:capabilityId/:verb`, readScope, authorize(), credentialScope, (c) =>
      invokeCapabilityStream({
        compiled,
        kind,
        localId: c.req.param("capabilityId"),
        verb: c.req.param("verb"),
        request: c.req.raw,
        context: context(c),
      }),
    );
  }
  return {
    manifest: compiled.manifest,
    publishManifest: async () => {
      await capabilityRegistry().upsert({
        key: `capabilities/${appId}`,
        value: { appId, manifest: compiled.manifest, presentation: compiled.presentation },
      });
    },
    routes: router,
    fetch: async (request: Request): Promise<Response> => router.fetch(request),
    authority: async (request: Request) => authority.fetch(request),
    async invoke(input: Omit<Parameters<typeof reviewCompiledCapability>[0], "compiled"> & { kind: "query" | "action"; review?: boolean }) {
      const params = { ...input, compiled };
      const result = input.review ? await reviewCompiledCapability(params) : await invokeCompiledCapability(params);
      const operation = input.kind === "action" ? compiled.actions.get(input.localId) : undefined;
      const serialized = serializeCapabilityProviderResult(result, {
        review: input.review === true,
        nonIdempotentAction: input.kind === "action" && operation?.manifest.idempotency === "none",
      });
      return new Response(serialized.body, { status: serialized.status, headers: { "content-type": "application/json" } });
    },
  };
}

export { createCapabilityRoutes as acceptanceCoreCapabilityRoutes } from "../../packages/cloud/src/api/capabilities";
export { startAppEventDelivery } from "../../packages/cloud/src/events/app-event-delivery";
/** Page loader seam for acceptance assertions against real Core query results. */
export { loadCodePage, targetKey } from "../../packages/cloud/src/ssr/code-page/load";
