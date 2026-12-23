import { Hono, type MiddlewareHandler } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { aiUsage } from "../ai/usage";
import { type AuthContext, auth, err, fail, ok, respond, v } from "../server";
import { noTransform } from "../server/middleware/no-transform";
import { AiUsageQuerySchema } from "../shared/ai-usage";

export const createAdminAiUsageRoutes = (
  authenticate: MiddlewareHandler<AuthContext> = auth.requireRole("admin"),
  service: typeof aiUsage = aiUsage,
) =>
  new Hono<AuthContext>()
    .use("*", noTransform())
    .use("*", authenticate)
    .get(
      "/report",
      describeRoute({ summary: "Explore AI usage, feedback and runs", tags: ["Admin AI usage"] }),
      v("query", AiUsageQuerySchema.strict()),
      async (c) => {
        const q = c.req.valid("query");
        return respond(c, ok(await service.report(q.range, q)));
      },
    )
    .get(
      "/report/:table",
      describeRoute({ summary: "Load one table of an AI usage report", tags: ["Admin AI usage"] }),
      v("param", z.object({ table: z.enum(["users", "models", "apps", "workflows", "launches", "feedback", "runs"]) })),
      v("query", AiUsageQuerySchema.strict()),
      async (c) => {
        const { table } = c.req.valid("param");
        const query = c.req.valid("query");
        const parts = service.parts(query.range, query);
        if (table === "runs") return c.json({ table, ...(await parts.runs()) } as const);
        if (table === "feedback") return c.json({ table, ...(await parts.feedback()) } as const);
        if (table === "launches") return c.json({ table, ...(await parts.launches()) } as const);
        return c.json({ table, ...(await parts.groups(table)) } as const);
      },
    )
    .get(
      "/facets",
      describeRoute({ summary: "Find AI usage filter values", tags: ["Admin AI usage"] }),
      v("query", AiUsageQuerySchema.extend({ field: z.enum(["userId", "modelId", "providerModel", "appId", "task"]) }).strict()),
      async (c) => {
        const q = c.req.valid("query");
        return respond(c, ok({ items: await service.facets(q.field, q.search ?? "", q) }));
      },
    )
    .get(
      "/runs/:kind/:id",
      describeRoute({ summary: "Read an AI run and its stored error", tags: ["Admin AI usage"] }),
      v("param", z.object({ kind: z.enum(["chat", "background", "live-transcription"]), id: z.uuid() })),
      async (c) => {
        const { kind, id } = c.req.valid("param");
        const result = await service.detail(kind, id);
        return result ? respond(c, ok(result)) : respond(c, fail(err.notFound("AI run")));
      },
    );
export default createAdminAiUsageRoutes();
