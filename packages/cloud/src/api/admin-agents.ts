import { Hono, type MiddlewareHandler } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { addAgentManager, listUnmanagedAgents } from "../ai/agents/unmanaged-agents";
import { UnmanagedAgentSchema } from "../contracts/admin-agents";
import { type AuthContext, auth, jsonResponse, respond, v } from "../server";
import { noTransform } from "../server/middleware/no-transform";

const AgentParamsSchema = z.object({ agentId: z.string().min(1).max(64) }).strict();
const NewManagerSchema = z.object({ userId: z.uuid() }).strict();

/** For an agent that nobody can manage any more. It shows no chat, no instructions and nobody who has access. */
export const createAdminAgentsRoutes = (authenticate: MiddlewareHandler<AuthContext> = auth.requireRole("admin")) =>
  new Hono<AuthContext>()
    .use("*", noTransform())
    .use("*", authenticate)
    .use("*", (c, next) => (c.req.method === "POST" ? auth.requireOAuthScope("write", "admin")(c, next) : next()))
    .use("*", async (c, next) => {
      c.header("Cache-Control", "no-store");
      await next();
    })
    .get(
      "/unmanaged",
      describeRoute({
        tags: ["Agents"],
        summary: "List the shared agents that nobody who can sign in manages",
        responses: { 200: jsonResponse(z.object({ items: z.array(UnmanagedAgentSchema) }), "The agents") },
      }),
      async (c) => c.json({ items: await listUnmanagedAgents() }),
    )
    .post(
      "/:agentId/managers",
      describeRoute({
        tags: ["Agents"],
        summary: "Let one person manage a shared agent that nobody manages",
        description: "Answers 409 while somebody who can sign in manages the agent. Each use leaves an entry in the audit log.",
        responses: { 200: jsonResponse(UnmanagedAgentSchema, "The agent that this person manages now") },
      }),
      v("param", AgentParamsSchema),
      v("json", NewManagerSchema),
      async (c) => {
        const user = c.get("user");
        return respond(
          c,
          await addAgentManager(
            { shortId: c.req.valid("param").agentId, userId: c.req.valid("json").userId },
            {
              authority: auth.getAuthority(c),
              actor: { userId: user.id, uid: user.uid, provider: user.provider, roles: user.roles },
              requestId: c.req.header("x-request-id"),
            },
          ),
        );
      },
    );

export default createAdminAgentsRoutes();
