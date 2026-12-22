import { type AuthContext, auth, jsonResponse, ok, REQUEST_IDLE_TIMEOUT_SECONDS, setRequestTimeout, v } from "@k2b/cloud/server";
import type { Result, ServiceError } from "@k2b/stdlib";
import { type Context, Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { baseSqlLimits, cancelBaseSql, runBaseSql } from "../../service/sql-service";
import { requestAccessScope } from "../shared";

import { SqlLimitsSchema, SqlResultSchema } from "../sql-schemas";

const Params = z.record(z.string(), z.string());
const Run = z.object({ sql: z.string(), params: Params.optional(), runId: z.uuid().optional() }).strict();
const ErrorBody = z.object({
  code: z.string(),
  message: z.string(),
  line: z.number().optional(),
  column: z.number().optional(),
  retryAfter: z.number().optional(),
  resetAt: z.string().optional(),
});
const responses = {
  400: jsonResponse(ErrorBody, "Invalid SQL or parameters"),
  403: jsonResponse(ErrorBody, "Read access required"),
  422: jsonResponse(ErrorBody, "Query time, memory or result limit reached"),
  429: jsonResponse(ErrorBody, "Hourly quota reached; Retry-After indicates reset"),
  503: jsonResponse(ErrorBody, "Pulse busy or store unavailable"),
};
const metadata = (summary: string, schema: z.ZodType) =>
  describeRoute({ tags: ["Pulse"], summary, responses: { ...responses, 200: jsonResponse(schema, summary) } });
const identity = (c: Context<AuthContext>) => ({
  actor: c.get("actor"),
  accessSubject: c.get("accessSubject"),
  scope: ok(requestAccessScope(c)),
  baseId: c.req.param("baseId")!,
  requestId: c.req.header("x-request-id"),
});
const answer = <T>(
  c: Context<AuthContext>,
  result: Result<T, ServiceError & { line?: number; column?: number; retryAfter?: number; resetAt?: string }>,
) => {
  if (!result.ok) {
    const error = result.error;
    const extras: Record<string, unknown> = {};
    for (const key of ["line", "column", "retryAfter", "resetAt"] as const) if (key in error) extras[key] = error[key];
    if ("retryAfter" in error) c.header("Retry-After", String(error.retryAfter));
    return c.json({ code: error.code, message: error.message, ...extras }, error.status);
  }
  return c.json(result.data);
};
const routes = new Hono<AuthContext>()
  .post(
    "/bases/:baseId/sql",
    auth.readOnly,
    metadata("Run read-only SQL in one Pulse base", SqlResultSchema),
    v("json", Run),
    async (c) => {
      // 5 s queue + largest profile 30 s + 2 s HTTP + 5 s KILL + replies.
      setRequestTimeout(c, 45);
      try {
        return answer(c, await runBaseSql({ ...identity(c), ...c.req.valid("json"), signal: c.req.raw.signal, via: "api" }));
      } finally {
        setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
      }
    },
  )
  .post(
    "/bases/:baseId/sql/cancel",
    metadata("Cancel this actor's Pulse SQL run", z.object({ cancelled: z.boolean() })),
    v("json", z.object({ runId: z.uuid() }).strict()),
    async (c) => answer(c, await cancelBaseSql({ ...identity(c), ...c.req.valid("json") })),
  )
  .get("/bases/:baseId/sql/limits", metadata("Read Pulse SQL limits and hourly quota", SqlLimitsSchema), async (c) =>
    answer(c, await baseSqlLimits(identity(c))),
  );
export default routes;
