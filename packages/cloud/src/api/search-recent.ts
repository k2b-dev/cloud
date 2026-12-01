import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { describeRoute } from "hono-openapi";
import type { z } from "zod";
import { readBoundedJson } from "../_internal/bounded-json";
import { getCapability } from "../_internal/registry";
import {
  CAPABILITY_MAX_RESULT_BYTES,
  type CapabilityRegistryEntry,
  type CloudResourceRef,
  capabilityResultSchema,
  cloudResourceRefAppId,
  ErrorResponseSchema,
  UniversalSearchDataSchema,
} from "../contracts";
import { type AuthContext, auth, expectUserBackedActor, jsonResponse, preferredLocale, requiresAuth, v } from "../server";
import { searchRecent } from "../services/search-recent";
import { dispatchCapability } from "./capabilities";
import { startBounded, waitWithin } from "./fanout";
import { readCloudResourceLink } from "./resource-links";
import { SEARCH_RECENT_SHOWN, type SearchRecentItem, SearchRecentOpenSchema, SearchRecentResponseSchema } from "./search/recent-schemas";
import { searchItemFromView, searchRowContext } from "./search/rows";
import type { SearchItem } from "./search/schemas";

/** Apps the list asks at once, so one open search never fans out to every app together. */
const APP_CONCURRENCY = 4;
const LookupResultSchema = capabilityResultSchema(UniversalSearchDataSchema, { consumer: true });

export type SearchRecentDependencies = {
  authenticate?: MiddlewareHandler<AuthContext>;
  store?: Pick<typeof searchRecent, "remember" | "list" | "clear">;
  getCapability?: typeof getCapability;
  dispatch?: typeof dispatchCapability;
  read?: typeof readCloudResourceLink;
};

type Caller = { request: Request; authority: ReturnType<typeof auth.getAuthority>; locale?: string; signal: AbortSignal };

const refKey = (ref: CloudResourceRef) => `${ref.type}\u0000${ref.id}`;

/**
 * The rows of one app's references as its search shows them: through each Query that declares lookups, as the person,
 * so a lost right or a deleted object is simply not in the answer. An app without lookups names each one through its
 * Type's reader: title and context, without place or Actions.
 */
const appRows = async (
  entry: CapabilityRegistryEntry,
  refs: readonly CloudResourceRef[],
  caller: Caller,
  dependencies: Required<Pick<SearchRecentDependencies, "dispatch" | "read">>,
): Promise<SearchItem[]> => {
  const context = searchRowContext(entry, caller.locale ?? "en");
  const lookups = entry.manifest.queries.filter((query) => query.universalSearch?.lookup);
  if (lookups.length) {
    const asked = new Set(refs.map(refKey));
    const answers = await Promise.all(
      lookups.map(async (query) => {
        const response = await waitWithin(
          dependencies.dispatch({
            request: caller.request,
            authority: caller.authority,
            locale: caller.locale,
            origin: "http",
            kind: "queries",
            appId: entry.appId,
            capabilityId: query.localId,
            input: { query: "", tags: [], refs, limit: refs.length },
          }),
          caller.signal,
        ).catch(() => undefined);
        if (!response?.ok) return [];
        const body = await readBoundedJson(response, CAPABILITY_MAX_RESULT_BYTES, caller.signal);
        const result = body.ok ? LookupResultSchema.safeParse(body.data) : undefined;
        const tag = query.universalSearch?.tags[0]?.tag.toLowerCase();
        // only what was asked: an app cannot add rows to the person's history
        return (result?.success ? result.data.data : []).flatMap((view) => {
          const item = asked.has(refKey(view.ref)) ? searchItemFromView(context, view, tag) : undefined;
          return item ? [item] : [];
        });
      }),
    );
    return answers.flat();
  }
  // each reference on its own: a reader that fails or answers late leaves out that one, not the app's others
  const read = await Promise.all(
    refs.map((ref) =>
      waitWithin(
        dependencies.read({ ref, request: caller.request, authority: caller.authority, locale: caller.locale }),
        caller.signal,
      ).catch(() => null),
    ),
  );
  return read.flatMap((link) =>
    link
      ? [
          {
            appId: context.appId,
            appName: context.appName,
            appIcon: context.appIcon,
            ...(context.appAccent ? { appAccent: context.appAccent } : {}),
            ...(context.typeTitles.has(link.ref.type) ? { typeName: context.typeTitles.get(link.ref.type) } : {}),
            readable: context.readableTypes.has(link.ref.type),
            ref: link.ref,
            title: link.title,
            href: link.href,
            ...(link.icon ? { icon: link.icon } : {}),
            ...(link.context ? { context: link.context } : {}),
          },
        ]
      : [],
  );
};

/**
 * What the person opened from the search, for its empty input. Core keeps references only; when the list is shown,
 * each app describes its own as its search does, as the person, so a lost right, a deleted object or a foreign one is
 * left out and every row says what the search says now.
 */
export function createSearchRecentRoutes(dependencies: SearchRecentDependencies, timeoutMs: number) {
  const store = dependencies.store ?? searchRecent;
  const lookup = dependencies.getCapability ?? getCapability;
  const answer = { dispatch: dependencies.dispatch ?? dispatchCapability, read: dependencies.read ?? readCloudResourceLink };
  return new Hono<AuthContext>()
    .use("/search/recent", dependencies.authenticate ?? auth.requireRole("authenticated"))
    .use("/search/recent", async (c, next) => {
      c.header("Cache-Control", "private, no-store");
      await next();
    })
    .get(
      "/search/recent",
      describeRoute({
        tags: ["Search"],
        summary: "List recently opened search results",
        description:
          "Up to eight resources the signed-in person opened from the search, newest first, as the search rows their apps show that person now. Resources the person can no longer read are left out.",
        ...requiresAuth,
        responses: {
          200: jsonResponse(SearchRecentResponseSchema, "Readable recently opened resources"),
          401: jsonResponse(ErrorResponseSchema, "Authentication required"),
          403: jsonResponse(ErrorResponseSchema, "User-backed actor required"),
        },
      }),
      async (c) => {
        const user = expectUserBackedActor(c);
        // The search's provider budget covers every app together.
        const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(timeoutMs)]);
        const caller: Caller = {
          request: new Request(c.req.raw, { signal }),
          authority: auth.getAuthority(c),
          locale: preferredLocale(c.req.raw.headers),
          signal,
        };
        const entries = await store.list(user.id, SEARCH_RECENT_SHOWN);
        const byApp = Map.groupBy(entries, (entry) => cloudResourceRefAppId(entry.ref));
        const settled = await Promise.all(
          startBounded(
            [...byApp],
            APP_CONCURRENCY,
            async ([appId, opened]) => {
              const entry = await waitWithin(lookup(appId), signal);
              return entry?.appId === appId
                ? appRows(
                    entry,
                    opened.map((row) => row.ref),
                    caller,
                    answer,
                  )
                : [];
            },
            // no fan-out deadline here: each call inside ends with the budget on its own, so a late reference costs
            // only itself
          ),
        );
        // An app that fails or answers late reads like resources that are gone; the rest still shows.
        const rows = new Map(
          settled.flatMap((result) => (result.status === "fulfilled" ? result.value : [])).map((row) => [refKey(row.ref), row]),
        );
        const items = entries.flatMap((entry): SearchRecentItem[] => {
          const row = rows.get(refKey(entry.ref));
          return row ? [{ ...row, openedAt: entry.openedAt }] : [];
        });
        return c.json({ items } satisfies z.infer<typeof SearchRecentResponseSchema>);
      },
    )
    .post(
      "/search/recent",
      describeRoute({
        tags: ["Search"],
        summary: "Remember an opened search result",
        description:
          "Records that the signed-in person opened this resource from the search. Core keeps the 20 newest references per person and stores no title.",
        ...requiresAuth,
        responses: {
          204: { description: "Remembered" },
          400: jsonResponse(ErrorResponseSchema, "Invalid resource reference"),
          401: jsonResponse(ErrorResponseSchema, "Authentication required"),
          403: jsonResponse(ErrorResponseSchema, "User-backed actor required"),
        },
      }),
      bodyLimit({ maxSize: 4 * 1024 }),
      v("json", SearchRecentOpenSchema),
      async (c) => {
        await store.remember(expectUserBackedActor(c).id, c.req.valid("json").ref);
        return c.body(null, 204);
      },
    )
    .delete(
      "/search/recent",
      describeRoute({
        tags: ["Search"],
        summary: "Clear recently opened search results",
        description: "Forgets every resource the signed-in person opened from the search.",
        ...requiresAuth,
        responses: {
          204: { description: "Cleared" },
          401: jsonResponse(ErrorResponseSchema, "Authentication required"),
          403: jsonResponse(ErrorResponseSchema, "User-backed actor required"),
        },
      }),
      async (c) => {
        await store.clear(expectUserBackedActor(c).id);
        return c.body(null, 204);
      },
    );
}
