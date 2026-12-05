import { CAPABILITY_MAX_REQUEST_BYTES, codeOverviewContracts } from "@k2b/cloud/contracts";
import { type AuthContext, auth, getLocale, jsonResponse, middleware } from "@k2b/cloud/server";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { z } from "zod";
import { type CodeContext, CodeDataError } from "../code/access";
import { countOverviewFailures, countOverviewRunDays, listManagedOverviewCode } from "../code/overview";
import { codeAuthoringFailure } from "./code-authoring";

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
          const parsed = contract.input.safeParse(await c.req.json().catch(() => null));
          if (!parsed.success) throw new CodeDataError("BAD_INPUT", "Invalid Code overview input.");
          const result = await service(parsed.data, {
            authority,
            locale: getLocale(c),
            signal: c.req.raw.signal,
            requestId: c.req.header("x-request-id"),
          });
          return c.json(contract.data.parse(result));
        } catch (error) {
          const failure = codeAuthoringFailure(error);
          return c.json(failure.body, failure.status);
        }
      },
    );
  }
  register("managed", codeOverviewContracts.managed, listManagedOverviewCode);
  register("days", codeOverviewContracts.days, countOverviewRunDays);
  register("failures", codeOverviewContracts.failures, countOverviewFailures);
  return router;
}
