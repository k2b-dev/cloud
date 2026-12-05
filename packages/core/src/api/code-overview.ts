import { CAPABILITY_MAX_REQUEST_BYTES, codeOverviewContracts } from "@k2b/cloud/contracts";
import { type AuthContext, auth, getLocale, jsonResponse, middleware, ratelimit } from "@k2b/cloud/server";
import { logger } from "@k2b/cloud/services";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { z } from "zod";
import { type CodeContext, CodeDataError, CodeOwnerUnavailableError, codePerson } from "../code/access";
import { countOverviewFailures, countOverviewRunDays, listManagedOverviewCode, managedOverviewAfter } from "../code/overview";
import { CodeRequestError } from "../code/requests";

// Three 800-ms page budgets fit in three seconds, leaving room for SSR,
// Load more and retry. Wait two windows because rejected attempts are counted too.
const managedWindowSecs = 3;
const managedRateLimit = ratelimit({ id: "code-overview-managed", limit: 3, windowSecs: managedWindowSecs });
const log = logger("core:code-overview");

/** Root viewer transport, so Core can check independent owners without exchanging a capability invocation. */
export function createCodeOverviewRoutes() {
  const router = new Hono<AuthContext>();
  // At most fifty short Code IDs and an IANA zone; no source or run content enters this read.
  router.use("*", middleware.noTransform(), bodyLimit({ maxSize: CAPABILITY_MAX_REQUEST_BYTES }), auth.requireRole("authenticated"));
  function register<I, O>(
    name: string,
    contract: { input: z.ZodType<I>; data: z.ZodType<O> },
    service: (input: I, context: CodeContext) => Promise<O>,
  ) {
    router.post(
      `/${name}`,
      auth.readOnly,
      middleware.openapi({
        tags: ["Code"],
        summary: `Read Code overview ${name}`,
        requestBody: { required: true, ...jsonResponse(contract.input, "Overview input") },
        responses: { 200: jsonResponse(contract.data, "Authorized overview") },
      }),
      async (c) => {
        try {
          const authority = auth.getAuthority(c);
          if (authority.credentialKind === "invocation") throw new CodeDataError("FORBIDDEN", "A top-level viewer credential is required.");
          const person = codePerson({ authority });
          const parsed = contract.input.safeParse(await c.req.json().catch(() => null));
          if (!parsed.success) throw new CodeDataError("BAD_INPUT", "Invalid Code overview input.");
          if (name === "managed") {
            await managedOverviewAfter(codeOverviewContracts.managed.input.parse(parsed.data).cursor, person.id);
            const rate = await managedRateLimit.check(`user:${person.id}`);
            if (rate.limited) {
              c.header("Retry-After", String(managedWindowSecs + Math.ceil(rate.resetIn / 1000)));
              return c.json({ code: "RATE_LIMITED", message: "Code overview is busy. Retry after the indicated delay." }, 429);
            }
          }
          const result = await service(parsed.data, {
            authority,
            locale: getLocale(c),
            signal: c.req.raw.signal,
            requestId: c.req.header("x-request-id"),
          });
          return c.json(contract.data.parse(result));
        } catch (error) {
          if (error instanceof CodeRequestError)
            return c.json(
              {
                code: error.code,
                message:
                  error.status === 504 ? "Code overview timed out. Retry the read." : "Code overview is unavailable. Retry the read.",
              },
              error.status,
            );
          if (error instanceof CodeDataError)
            return c.json(
              { code: error.code, message: error.message },
              error.code === "FORBIDDEN" ? 403 : error.code === "NOT_FOUND" ? 404 : 400,
            );
          if (error instanceof CodeOwnerUnavailableError)
            return c.json({ code: "code_owner_unavailable", message: "Code overview is unavailable. Retry the read." }, 503);
          log.error("Code overview read failed", { error: error instanceof Error ? error.message : "Unknown error" });
          return c.json({ code: "code_overview_failed", message: "Code overview is unavailable. Retry the read." }, 500);
        }
      },
    );
  }
  register("managed", codeOverviewContracts.managed, listManagedOverviewCode);
  register("days", codeOverviewContracts.days, countOverviewRunDays);
  register("failures", codeOverviewContracts.failures, countOverviewFailures);
  return router;
}
