import { Hono } from "hono";
import { type AuthContext, auth, err, fail, getLocale, ok, respond } from "../../server";
import { isInPerson } from "../../server/in-person";
import { listAgents } from "./agent-list";
import { ensureDefaultAgent } from "./personal-agents";

/** Under `/api/ai/agents`. Only Core has these routes, because only Core creates the account of an agent. */
export const agentRoutes = new Hono<AuthContext>()
  .get("/", async (c) => respond(c, ok({ agents: await listAgents(auth.getAuthority(c), { locale: getLocale(c) }) })))
  // Gives the person who asks a default agent if they have none. A program that acts for a person cannot do it.
  .post("/default", async (c) => {
    const authority = auth.getAuthority(c);
    if (authority.actor.kind !== "user" || !isInPerson(authority))
      return respond(c, fail(err.forbidden("Only a person who is signed in can do this")));
    const agent = await ensureDefaultAgent({ userId: authority.actor.user.id });
    return respond(c, agent.ok ? ok() : agent);
  });
