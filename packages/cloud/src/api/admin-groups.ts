import { type Context, Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { GroupDirectoryPageSchema, GroupMembersPageSchema } from "../contracts";
import { type AuthContext, auth, expectUserBackedActor, jsonResponse, requiresAuth, respond, v } from "../server";
import { noTransform } from "../server/middleware/no-transform";
import { accountsAppService } from "../services";
import { GROUPS_SEARCH_MAX, isGroupsCursor } from "../services/accounts/group-directory";
import { isMembersCursor, MEMBERS_SEARCH_MAX } from "../services/accounts/group-members";

const actorOf = (c: Context<AuthContext>) => {
  const { id, uid, roles, provider } = expectUserBackedActor(c);
  return { userId: id, uid, roles, provider };
};

/**
 * Administration › Sign-in › Groups: the pages of the list and of a group's members after the first, which the server
 * renders. The service decides whose groups they are: an administrator's all, a manager's own.
 */
export const createAdminGroupRoutes = (service: Pick<typeof accountsAppService, "group"> = accountsAppService) =>
  new Hono<AuthContext>()
    // names and descriptions that other people chose stand beside each other
    .use("*", noTransform())
    .use(auth.requireRole("user"))
    .get(
      "/",
      describeRoute({
        tags: ["Groups"],
        summary: "List groups with their members, managers and apps",
        description: "Every group for an administrator; the Core groups they manage for anyone else who manages some.",
        ...requiresAuth,
        responses: { 200: jsonResponse(GroupDirectoryPageSchema, "One page of the list") },
      }),
      v(
        "query",
        z.object({
          q: z.string().max(GROUPS_SEARCH_MAX).optional(),
          after: z.string().max(2000).refine(isGroupsCursor).optional(),
        }),
      ),
      async (c) => {
        const { q, after } = c.req.valid("query");
        return respond(c, () => service.group.directory({ actor: actorOf(c), search: q?.trim() || undefined, after }));
      },
    )
    .get(
      "/:id/members",
      describeRoute({
        tags: ["Groups"],
        summary: "List everyone in a group",
        description: "Directly and through the groups it contains, each once, for whoever may read the group's record.",
        ...requiresAuth,
        responses: { 200: jsonResponse(GroupMembersPageSchema, "One page of members, by name") },
      }),
      v("param", z.object({ id: z.uuid() })),
      v(
        "query",
        z.object({
          q: z.string().max(MEMBERS_SEARCH_MAX).optional(),
          after: z.string().max(2000).refine(isMembersCursor).optional(),
        }),
      ),
      async (c) => {
        const { q, after } = c.req.valid("query");
        return respond(c, () =>
          service.group.everyone({ actor: actorOf(c), id: c.req.valid("param").id, search: q?.trim() || undefined, after }),
        );
      },
    );

export default createAdminGroupRoutes();
