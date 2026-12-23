import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { CAPABILITY_MAX_RESULT_BYTES } from "../contracts/capability-limits";
import { type AuthContext, err, fail, respond, v } from "../server";
import { AiFormConflict, AiFormInvalid, type AiFormTarget } from "./forms";
import { AiFormInputSchema, toAiErrorResponse } from "./http";
import type { AiChatRequestContext } from "./request-context";

export function createAiFormRoutes(dependencies: {
  resolveContext: (c: import("hono").Context<AuthContext>) => Promise<AiChatRequestContext | Response>;
  submit: (c: import("hono").Context<AuthContext>, context: AiChatRequestContext, target: AiFormTarget) => Promise<Response>;
}) {
  return new Hono<AuthContext>().post(
    "/:conversationId/forms",
    bodyLimit({ maxSize: CAPABILITY_MAX_RESULT_BYTES }),
    v("json", AiFormInputSchema),
    async (c) => {
      const context = await dependencies.resolveContext(c);
      if (context instanceof Response) return context;
      if (context.actor.kind !== "user" || !context.signedInSession)
        return respond(c, fail(err.forbidden("Forms require a signed-in browser session.")));
      try {
        return await dependencies.submit(c, context, c.req.valid("json"));
      } catch (error) {
        if (error instanceof AiFormInvalid) return c.json({ status: "invalid", errors: error.errors });
        if (error instanceof AiFormConflict && error.code !== "form_busy") return c.json({ status: "expired" });
        if (error instanceof AiFormConflict) return c.json({ status: "failed" }, 409);
        return toAiErrorResponse(c, error);
      }
    },
  );
}
