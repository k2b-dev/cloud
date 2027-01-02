import { Hono } from "hono";
import { type AuthContext, auth, err, fail, ok, respond } from "../../server";
import { isInPerson } from "../../server/in-person";
import { agentAccessRoutes } from "./agent-access-routes";
import { resumeAgentMandates } from "./agent-mandates";
import { ensureDefaultAgent } from "./personal-agents";

/** Under `/api/ai/agents`. Only Core has these routes, because only Core creates the account of an agent. */
export const agentRoutes = new Hono<AuthContext>()
  .route("/", agentAccessRoutes)
  // Gives the person who asks a default agent if they have none, and lets their stopped agents go on. Nobody can do this for
  // them: no program, no agent and no administrator.
  .post("/default", async (c) => {
    const authority = auth.getAuthority(c);
    if (authority.actor.kind !== "user" || !isInPerson(authority))
      return respond(c, fail(err.forbidden("Only a person who is signed in can do this")));
    const agent = await ensureDefaultAgent({ userId: authority.actor.user.id });
    if (!agent.ok) return respond(c, agent);
    await resumeAgentMandates(authority.actor.user.id);
    return respond(c, ok());
  });
