import { type Context, Hono } from "hono";
import { z } from "zod";
import { type Principal, PrincipalSchema } from "../../contracts/shared";
import { type AuthContext, auth, getLocale, ok, respond, v } from "../../server";
import { AccessMutationBusyError } from "../../server/services/access";
import type { AgentCaller } from "./agent-changes";
import { grantAgentAccess, listAgentGrants, revokeAgentAccess, updateAgentAccess } from "./agent-grants";
import { agentWords } from "./agent-messages";
import { AGENT_ACCESS_LEVELS } from "./contracts";

/** With its ID as the database writes it, in small letters. So one recipient is never two. */
const RecipientSchema = PrincipalSchema.transform((principal): Principal => {
  switch (principal.type) {
    case "user":
      return { type: "user", userId: principal.userId.toLowerCase() };
    case "group":
      return { type: "group", groupId: principal.groupId.toLowerCase() };
    case "service_account":
      return { type: "service_account", serviceAccountId: principal.serviceAccountId.toLowerCase() };
    default:
      return principal;
  }
});
const PermissionSchema = z.enum(AGENT_ACCESS_LEVELS);
/** The `revision` of the last answer. With it a change is refused when somebody else was faster. */
const expectedRevision = z.string().max(100).optional();
const GrantSchema = z.object({ principal: RecipientSchema, permission: PermissionSchema, expectedRevision }).strict();
const UpdateSchema = z.object({ permission: PermissionSchema, expectedRevision }).strict();
const RevokeSchema = z.object({ expectedRevision }).strict();

const callerOf = (c: Context<AuthContext>): AgentCaller => ({ authority: auth.getAuthority(c), locale: getLocale(c) });

/**
 * Who can use or manage a shared agent, for its access dialog. Who may ask and what an entry can be, the functions decide.
 * An agent of a person answers like one that does not exist.
 */
export const agentAccessRoutes = new Hono<AuthContext>()
  .onError((error, c) => {
    if (!(error instanceof AccessMutationBusyError)) throw error;
    return c.json({ code: error.code, message: agentWords(getLocale(c)).busy, retryable: true }, 409);
  })
  .get("/:agentId/access", async (c) => respond(c, listAgentGrants({ shortId: c.req.param("agentId") }, callerOf(c))))
  .post("/:agentId/access", v("json", GrantSchema), async (c) =>
    respond(c, grantAgentAccess({ shortId: c.req.param("agentId")!, ...c.req.valid("json") }, callerOf(c)), 201),
  )
  .patch("/:agentId/access/:accessId", v("json", UpdateSchema), async (c) => {
    const entry = { shortId: c.req.param("agentId")!, id: c.req.param("accessId")! };
    const updated = await updateAgentAccess({ ...entry, ...c.req.valid("json") }, callerOf(c));
    return respond(c, updated.ok ? ok({ updated: true, ...updated.data }) : updated);
  })
  .delete("/:agentId/access/:accessId", v("query", RevokeSchema), async (c) => {
    const entry = { shortId: c.req.param("agentId")!, id: c.req.param("accessId")! };
    const revoked = await revokeAgentAccess({ ...entry, ...c.req.valid("query") }, callerOf(c));
    return respond(c, revoked.ok ? ok({ deleted: true, ...revoked.data }) : revoked);
  });
