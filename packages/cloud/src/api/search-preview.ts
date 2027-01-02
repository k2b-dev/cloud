import { Hono, type MiddlewareHandler } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { expectUserBackedActor } from "../_internal/acting-user";
import { readBoundedJson } from "../_internal/bounded-json";
import { getApp, getCapability } from "../_internal/registry";
import { aiResourceKey, nameAiResources } from "../ai/resource-readers";
import { type BoundBlockView, bindView, blockReferenceKey, nameBlockReferences, untitledBlockReferences, validateBlocks } from "../blocks";
import { ErrorResponseSchema } from "../contracts";
import {
  CAPABILITY_MAX_RESULT_BYTES,
  CloudResourceRefSchema,
  capabilityResultSchema,
  cloudResourceRefAppId,
  PresentedViewSchema,
  resolveCapabilityResourceReader,
} from "../contracts/capabilities";
import { pageViewLevel } from "../contracts/capability-view-level";
import { type AuthContext, auth, jsonResponse, preferredLocale, type RequestAuthority, requiresAuth, v } from "../server";
import { dispatchCapability } from "./capabilities";
import { waitWithin } from "./fanout";
import { issueViewForm } from "./issued-forms";

export const SearchPreviewQuerySchema = CloudResourceRefSchema;
export const SearchPreviewResponseSchema = z.object({ view: PresentedViewSchema.nullable(), formId: z.uuid().optional() });

export type SearchPreviewDependencies = {
  getCapability?: typeof getCapability;
  getApp?: typeof getApp;
  dispatch?: typeof dispatchCapability;
  nameResources?: typeof nameAiResources;
};

/** Optional presentation only: the Type's reader authorizes the person's own request. */
async function readSearchPreview(
  params: { ref: z.infer<typeof CloudResourceRefSchema>; request: Request; authority: RequestAuthority; locale?: string },
  dependencies: SearchPreviewDependencies = {},
): Promise<BoundBlockView | null> {
  const { request, ref } = params;
  request.signal.throwIfAborted();
  const appId = cloudResourceRefAppId(ref);
  const capability = await (dependencies.getCapability ?? getCapability)(appId);
  if (!capability || capability.appId !== appId) return null;
  const reader = resolveCapabilityResourceReader(capability.manifest, ref);
  if (!reader) return null;
  request.signal.throwIfAborted();
  const response = await (dependencies.dispatch ?? dispatchCapability)({
    request,
    authority: params.authority,
    locale: params.locale,
    origin: "http",
    viewLevel: pageViewLevel(request.headers),
    kind: "queries",
    appId,
    capabilityId: reader.localId,
    input: { id: ref.id },
  });
  if (!response.ok) return null;
  const body = await readBoundedJson(response, CAPABILITY_MAX_RESULT_BYTES, request.signal);
  if (!body.ok) return null;
  const result = capabilityResultSchema(z.unknown(), { consumer: true }).safeParse(body.data);
  if (!result.success || !result.data.view) return null;
  const app = await (dependencies.getApp ?? getApp)(appId);
  if (!app || app.id !== appId) return null;
  request.signal.throwIfAborted();
  const view = bindView(result.data.view, result.data.data);
  const blocks = validateBlocks(view.blocks, "preview", { appId, appPrefixes: app.routes, envelope: result.data });
  // Other apps' objects in the preview carry the names their own readers give this person, or none.
  const refs = untitledBlockReferences(blocks);
  if (!refs.length) return { version: 1, blocks };
  request.signal.throwIfAborted();
  const names = await (dependencies.nameResources ?? nameAiResources)({
    refs,
    authority: params.authority,
    locale: params.locale ?? "en",
    signal: request.signal,
    path: "/api/search/preview",
  });
  const titles = new Map(
    refs.flatMap((ref) => {
      const name = names.get(aiResourceKey(ref));
      return name ? [[blockReferenceKey(ref), name.title] as const] : [];
    }),
  );
  return { version: 1, blocks: nameBlockReferences(blocks, titles) };
}

export function createSearchPreviewRoutes(
  dependencies: SearchPreviewDependencies & { authenticate?: MiddlewareHandler<AuthContext> },
  timeoutMs: number,
) {
  return new Hono<AuthContext>().use("/search/preview", dependencies.authenticate ?? auth.requireRole("authenticated")).get(
    "/search/preview",
    describeRoute({
      tags: ["Search"],
      summary: "Preview a search resource",
      description: "Calls the resource reader as the signed-in person. Unavailable previews return a null view.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SearchPreviewResponseSchema, "Bound reader view, or null for the search facts fallback"),
        400: jsonResponse(ErrorResponseSchema, "Invalid resource reference"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "User-backed actor required"),
      },
    }),
    v("query", SearchPreviewQuerySchema),
    async (c) => {
      expectUserBackedActor(c);
      c.header("Cache-Control", "private, no-store");
      // Reuse search's provider budget for registry access, credential exchange and the reader together.
      const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(timeoutMs)]);
      const request = new Request(c.req.raw, { signal });
      let view: BoundBlockView | null = null;
      try {
        view = await waitWithin(
          readSearchPreview(
            {
              ref: c.req.valid("query"),
              request,
              authority: auth.getAuthority(c),
              locale: preferredLocale(c.req.raw.headers),
            },
            dependencies,
          ),
          signal,
        );
        const formId =
          view &&
          (await waitWithin(
            issueViewForm(auth.getAuthority(c), cloudResourceRefAppId(c.req.valid("query")), { host: "preview" }, view.blocks),
            signal,
          ));
        return c.json({ view, ...(formId ? { formId } : {}) });
      } catch {
        // An unavailable reader or form store leaves the ordinary search facts usable.
        return c.json({ view: null });
      }
    },
  );
}
