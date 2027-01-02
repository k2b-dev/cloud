import { Hono } from "hono";
import { type AuthContext, auth, err, fail, getLocale, ok, respond } from "../../server";
import { hasCredentialScope } from "../../server/credential-scope";
import { isInPerson } from "../../server/in-person";
import { listAiOpenQuestions } from "../open-questions";
import { agentsWithWaiting, listAgents } from "./agent-list";
import { ensureDefaultAgent } from "./personal-agents";

/** Under `/api/ai/agents`. Only Core has these routes, because only Core creates the account of an agent. */
export const agentRoutes = new Hono<AuthContext>()
  .get("/", async (c) => {
    const [authority, locale] = [auth.getAuthority(c), getLocale(c)];
    // A limited key that may not read gets this answer also from the capability that counts what waits.
    if (!hasCredentialScope(authority, "core", "read", "admin")) return respond(c, fail(err.forbidden("This key may not read")));
    const [agents, questions] = await Promise.all([
      listAgents(authority, { locale }),
      // Only the numbers are read, so the time zone of the cards does not matter.
      listAiOpenQuestions({ asker: authority, authority, locale, timeZone: "UTC" }),
    ]);
    return respond(c, ok(agentsWithWaiting(agents, questions)));
  })
  // Gives the person who asks a default agent if they have none. A program that acts for a person cannot do it.
  .post("/default", async (c) => {
    const authority = auth.getAuthority(c);
    if (authority.actor.kind !== "user" || !isInPerson(authority))
      return respond(c, fail(err.forbidden("Only a person who is signed in can do this")));
    const agent = await ensureDefaultAgent({ userId: authority.actor.user.id });
    return respond(c, agent.ok ? ok() : agent);
  });
