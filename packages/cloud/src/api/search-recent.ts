import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { describeRoute } from "hono-openapi";
import type { z } from "zod";
import { ErrorResponseSchema } from "../contracts";
import { type AuthContext, auth, expectUserBackedActor, jsonResponse, preferredLocale, requiresAuth, v } from "../server";
import { searchRecent } from "../services/search-recent";
import { startBounded, waitWithin } from "./fanout";
import { readCloudResourceLink } from "./resource-links";
import { SEARCH_RECENT_SHOWN, type SearchRecentItem, SearchRecentOpenSchema, SearchRecentResponseSchema } from "./search/recent-schemas";

/** Readers the list asks at once, so one open search never fans out to every app together. */
const READER_CONCURRENCY = 4;

export type SearchRecentDependencies = {
  authenticate?: MiddlewareHandler<AuthContext>;
  store?: Pick<typeof searchRecent, "remember" | "list" | "clear">;
  read?: typeof readCloudResourceLink;
};

/**
 * What the person opened from the search, for its empty input. Core keeps references only; each one is read through
 * its Type's reader as the person when the list is shown, so a lost right, a deleted object or a foreign one is left out
 * and every title is the one the reader names for this person.
 */
export function createSearchRecentRoutes(dependencies: SearchRecentDependencies, timeoutMs: number) {
  const store = dependencies.store ?? searchRecent;
  const read = dependencies.read ?? readCloudResourceLink;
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
          "Up to eight resources the signed-in person opened from the search, newest first, each read through its resource reader as that person. Resources the person can no longer read are left out.",
        ...requiresAuth,
        responses: {
          200: jsonResponse(SearchRecentResponseSchema, "Readable recently opened resources"),
          401: jsonResponse(ErrorResponseSchema, "Authentication required"),
          403: jsonResponse(ErrorResponseSchema, "User-backed actor required"),
        },
      }),
      async (c) => {
        const user = expectUserBackedActor(c);
        // The search's provider budget covers every reader together.
        const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(timeoutMs)]);
        const request = new Request(c.req.raw, { signal });
        const authority = auth.getAuthority(c);
        const locale = preferredLocale(c.req.raw.headers);
        const entries = await store.list(user.id, SEARCH_RECENT_SHOWN);
        const settled = await Promise.all(
          startBounded(
            entries,
            READER_CONCURRENCY,
            async (entry): Promise<SearchRecentItem | null> => {
              const resolved = await waitWithin(read({ ref: entry.ref, request, authority, locale }), signal);
              return resolved ? { ...resolved, openedAt: entry.openedAt } : null;
            },
            signal,
          ),
        );
        // A reader that fails or answers late reads like a resource that is gone; the rest still shows.
        const items = settled.flatMap((result) => (result.status === "fulfilled" && result.value ? [result.value] : []));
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
