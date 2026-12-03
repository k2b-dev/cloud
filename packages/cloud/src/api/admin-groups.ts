import { type Context, Hono, type MiddlewareHandler } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { BaseGroupSchema, GroupDirectoryPageSchema, GroupMembersPageSchema, GroupRecordSchema } from "../contracts";
import { type AuthContext, auth, expectUserBackedActor, jsonResponse, requiresAdmin, requiresAuth, respond, v } from "../server";
import { noTransform } from "../server/middleware/no-transform";
import { accountsAppService } from "../services";
import { GROUPS_SEARCH_MAX, isGroupsCursor } from "../services/accounts/group-directory";
import { isMembersCursor, MEMBERS_SEARCH_MAX } from "../services/accounts/group-members";

/** Longest description of a group the service takes. */
const DESCRIPTION_MAX = 4000;
const IdSchema = z.object({ id: z.uuid() });
/** Core's short form of a group name, as the group dialogs have always made it. */
const GroupNameSchema = z
  .string()
  .max(120)
  .transform((value) =>
    value
      .trim()
      .toLowerCase()
      .replace(/[_ ]/g, "-")
      .replace(/[^a-z0-9-]/g, ""),
  )
  .pipe(z.string().min(1));
const EntryType = z.enum(["user", "group", "service_account"]);
const EntrySchema = z.object({ type: EntryType, id: z.uuid() });
const EntryParamSchema = z.object({ id: z.uuid(), type: EntryType, entry: z.uuid() });
/** One entry of a group as the service names it. */
const entryOf = (entry: z.infer<typeof EntrySchema>) =>
  entry.type === "user" ? { userId: entry.id } : entry.type === "group" ? { groupId: entry.id } : { serviceAccountId: entry.id };

const actorOf = (c: Context<AuthContext>) => {
  const { id, uid, roles, provider } = expectUserBackedActor(c);
  return { userId: id, uid, roles, provider };
};

/**
 * Administration › Sign-in › Groups: the pages of the list and of a group's members after the first, which the server
 * renders, and the deeds on Core's groups. The service decides whose groups they are: an administrator's all, a manager's own.
 */
export const createAdminGroupRoutes = (
  service: Pick<typeof accountsAppService, "group"> = accountsAppService,
  /** Who may enter; tests pass a person of their own. */
  gate: MiddlewareHandler<AuthContext> = auth.requireRole("user"),
) =>
  new Hono<AuthContext>()
    // names and descriptions that other people chose stand beside each other
    .use("*", noTransform())
    .use(gate)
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
      "/:id",
      describeRoute({
        tags: ["Groups"],
        summary: "Show a group",
        description: "What it contains, who manages it, what contains it and, for administrators, what it opens.",
        ...requiresAuth,
        responses: { 200: jsonResponse(GroupRecordSchema, "The group") },
      }),
      v("param", IdSchema),
      async (c) => respond(c, () => service.group.record({ actor: actorOf(c), id: c.req.valid("param").id })),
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
    )
    .post(
      "/",
      describeRoute({
        tags: ["Groups"],
        summary: "Create a Core group",
        description: "Administrators only. The name takes Core's short form: lower case, hyphens for spaces, letters and digits.",
        ...requiresAdmin,
        responses: { 201: jsonResponse(BaseGroupSchema, "The new group") },
      }),
      v("json", z.object({ name: GroupNameSchema, description: z.string().trim().max(DESCRIPTION_MAX).optional() })),
      async (c) => {
        const { name, description } = c.req.valid("json");
        return respond(
          c,
          () => service.group.create({ actor: actorOf(c), provider: "local", name, description: description || undefined }),
          201,
        );
      },
    )
    .patch(
      "/:id",
      describeRoute({
        tags: ["Groups"],
        summary: "Change what a Core group is for",
        description: "Administrators only. An empty description removes it.",
        ...requiresAdmin,
        responses: { 200: jsonResponse(z.null(), "Changed") },
      }),
      v("param", IdSchema),
      v("json", z.object({ description: z.string().trim().max(DESCRIPTION_MAX) })),
      async (c) =>
        respond(c, () =>
          service.group.update({
            actor: actorOf(c),
            id: c.req.valid("param").id,
            provider: "local",
            description: c.req.valid("json").description,
          }),
        ),
    )
    .delete(
      "/:id",
      describeRoute({
        tags: ["Groups"],
        summary: "Delete a Core group",
        description: "Administrators only. Its members keep their accounts; what only this group opened ends for them.",
        ...requiresAdmin,
        responses: { 200: jsonResponse(z.null(), "Deleted") },
      }),
      v("param", IdSchema),
      async (c) => respond(c, () => service.group.remove({ actor: actorOf(c), id: c.req.valid("param").id, provider: "local" })),
    )
    .post(
      "/:id/members",
      describeRoute({
        tags: ["Groups"],
        summary: "Add a member to a Core group",
        description: "A person, guest, agent or Core group. Administrators, and whoever manages the group.",
        ...requiresAuth,
        responses: { 200: jsonResponse(z.null(), "Added") },
      }),
      v("param", IdSchema),
      v("json", EntrySchema),
      async (c) =>
        respond(c, () =>
          service.group.member.add({ actor: actorOf(c), id: c.req.valid("param").id, provider: "local", ...entryOf(c.req.valid("json")) }),
        ),
    )
    .delete(
      "/:id/members/:type/:entry",
      describeRoute({
        tags: ["Groups"],
        summary: "Remove a member from a Core group",
        description: "Only who stands in the group directly. Administrators, and whoever manages the group.",
        ...requiresAuth,
        responses: { 200: jsonResponse(z.null(), "Removed") },
      }),
      v("param", EntryParamSchema),
      async (c) => {
        const { id, ...entry } = c.req.valid("param");
        return respond(c, () =>
          service.group.member.remove({ actor: actorOf(c), id, provider: "local", ...entryOf({ type: entry.type, id: entry.entry }) }),
        );
      },
    )
    .post(
      "/:id/managers",
      describeRoute({
        tags: ["Groups"],
        summary: "Add a manager to a Core group",
        description: "Administrators only.",
        ...requiresAdmin,
        responses: { 200: jsonResponse(z.null(), "Added") },
      }),
      v("param", IdSchema),
      v("json", EntrySchema),
      async (c) =>
        respond(c, () =>
          service.group.manager.add({ actor: actorOf(c), id: c.req.valid("param").id, provider: "local", ...entryOf(c.req.valid("json")) }),
        ),
    )
    .delete(
      "/:id/managers/:type/:entry",
      describeRoute({
        tags: ["Groups"],
        summary: "Remove a manager from a Core group",
        description: "Administrators only.",
        ...requiresAdmin,
        responses: { 200: jsonResponse(z.null(), "Removed") },
      }),
      v("param", EntryParamSchema),
      async (c) => {
        const { id, ...entry } = c.req.valid("param");
        return respond(c, () =>
          service.group.manager.remove({ actor: actorOf(c), id, provider: "local", ...entryOf({ type: entry.type, id: entry.entry }) }),
        );
      },
    );

export default createAdminGroupRoutes();
