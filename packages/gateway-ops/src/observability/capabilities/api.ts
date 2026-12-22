import { middleware } from "@k2b/cloud/server";
/**
 * Capability execution history API.
 *
 * The same rows the admin page renders, so a script or agent can answer "what
 * did the assistant actually do" without scraping HTML. Read-only: the
 * dispatcher owns every write to this history.
 */

import { listCapabilityExecutions, summarizeCapabilityExecutions } from "@k2b/cloud/capabilities/store";
import { type AuthContext, auth, getDateConfig, getLocale, rateLimit, respond, v } from "@k2b/cloud/server";
import { err, fail, ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { z } from "zod";
import { ORIGIN_FILTERS, STATUS_FILTERS, WINDOW_MS, WINDOWS } from "./filters";
import { EXECUTIONS_PER_PAGE } from "./query";
import { executionApps, executionRows } from "./rows";

const FilterQuerySchema = z.object({
  app: z.string().trim().min(1).max(200).optional(),
  capability: z.string().trim().min(1).max(200).optional(),
  origin: z.enum(ORIGIN_FILTERS).default("all"),
  status: z.enum(STATUS_FILTERS).default("all"),
  user: z.string().uuid().optional(),
  destructive: z.coerce.boolean().default(false),
  window: z.enum(WINDOWS).default("24h"),
});

const ListQuerySchema = FilterQuerySchema.extend({
  cursor: z.string().trim().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

type FilterQuery = z.infer<typeof FilterQuerySchema>;

const storeFilter = (query: FilterQuery) => ({
  ...(query.app ? { appId: query.app } : {}),
  ...(query.capability ? { capability: query.capability } : {}),
  ...(query.origin === "all" ? {} : { origin: query.origin }),
  ...(query.status === "all" ? {} : { status: query.status }),
  ...(query.user ? { userId: query.user } : {}),
  ...(query.destructive ? { destructive: true } : {}),
  since: new Date(Date.now() - WINDOW_MS[query.window]),
});

const app = new Hono<AuthContext>()
  .use("*", middleware.noTransform())
  .use(rateLimit())
  .use(auth.requireRole("admin"))

  /** Counts and latency for one range — the call that answers "is anything failing". */
  .get("/", v("query", FilterQuerySchema), async (c) =>
    respond(c, ok(await summarizeCapabilityExecutions(storeFilter(c.req.valid("query"))))),
  )

  .get(
    "/rows",
    auth.requireOAuthScope("read", "admin"),
    v(
      "query",
      FilterQuerySchema.extend({
        destructive: z.literal("1").optional(),
        cursor: ListQuerySchema.shape.cursor,
      }),
    ),
    async (c) => {
      const query = c.req.valid("query");
      c.header("Cache-Control", "private, no-store");
      const [page, appOf] = await Promise.all([
        listCapabilityExecutions({
          ...storeFilter({ ...query, destructive: query.destructive === "1" }),
          limit: EXECUTIONS_PER_PAGE,
          cursor: query.cursor,
        }),
        executionApps(),
      ]);
      const { items } = await executionRows(page.items, appOf, getLocale(c), getDateConfig(c));
      return respond(c, ok({ items, nextCursor: page.nextCursor ?? null }));
    },
  )

  .get("/executions", v("query", ListQuerySchema), async (c) => {
    const query = c.req.valid("query");
    const page = await listCapabilityExecutions({
      ...storeFilter(query),
      limit: query.limit,
      ...(query.cursor ? { cursor: query.cursor } : {}),
    });
    return respond(c, ok(page));
  })

  /**
   * One correlated call. The request ID is the correlation key shared with the
   * app audit row and the request logs, so it is the identifier an operator
   * already has; a request that dispatched several capabilities returns each.
   */
  .get("/executions/:requestId", v("param", z.object({ requestId: z.string().trim().min(1).max(200) })), async (c) => {
    const { items } = await listCapabilityExecutions({ requestId: c.req.valid("param").requestId, limit: 50 });
    return respond(c, items.length > 0 ? ok({ items }) : fail(err.notFound("Capability execution")));
  });

export default app;
export type ApiType = typeof app;
