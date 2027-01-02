import { Hono } from "hono";
import { z } from "zod";
import { AgentThreadsQuerySchema } from "../../contracts/agent-threads";
import { type AuthContext, auth, err, fail, getLocale, getTimeZone, ok, respond, v } from "../../server";
import { isInPerson } from "../../server/in-person";
import { listAgentThreads } from "./agent-threads";
import { ensureDefaultAgent } from "./personal-agents";

/** Under `/api/ai/agents`. Only Core has these routes, because only Core creates the account of an agent. */
export const agentRoutes = new Hono<AuthContext>()
  // Gives the person who asks a default agent if they have none. A program that acts for a person cannot do it.
  .post("/default", async (c) => {
    const authority = auth.getAuthority(c);
    if (authority.actor.kind !== "user" || !isInPerson(authority))
      return respond(c, fail(err.forbidden("Only a person who is signed in can do this")));
    const agent = await ensureDefaultAgent({ userId: authority.actor.user.id });
    return respond(c, agent.ok ? ok() : agent);
  })
  .get("/:agentId/threads", v("param", z.object({ agentId: z.string() })), v("query", AgentThreadsQuerySchema), async (c) => {
    const words = { locale: getLocale(c), timeZone: getTimeZone(c) };
    return respond(c, await listAgentThreads(auth.getAuthority(c), c.req.valid("param").agentId, { ...c.req.valid("query"), ...words }));
  });
