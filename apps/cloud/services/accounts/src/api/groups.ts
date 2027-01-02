import { type AuthContext, auth, getLocale, jsonResponse, requiresAdmin, requiresAuth, respond, v } from "@k2b/cloud/server";
import { accountsAppService as accountsService } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { type Context, Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import {
  BaseGroupSchema,
  CreateGroupSchema,
  createPagination,
  ErrorResponseSchema,
  GroupManagerInputSchema,
  GroupMemberInputSchema,
  GroupRelationColumnKeySchema,
  GroupRelationDepthSchema,
  GroupRelationsSchema,
  MessageResponseSchema,
  PaginationQuerySchema,
  PaginationResponseSchema,
  parsePagination,
  SearchQuerySchema,
  UpdateGroupSchema,
} from "@/contracts";
import { expectPerson, toAccountsActor } from "@/shared/actor";
import { accountsApiMessages } from "./messages";

const GroupsListResponseSchema = z.object({
  groups: z.array(BaseGroupSchema.extend({ managed: z.boolean().describe("Whether the caller is a manager of this group") })),
  pagination: PaginationResponseSchema,
});
type BaseGroupResponse = z.infer<typeof BaseGroupSchema>;
type MessageResponse = z.infer<typeof MessageResponseSchema>;
const GroupPosixResponseSchema = MessageResponseSchema.extend({ gidNumber: z.number().nullable() });
const GroupIdParamSchema = z.object({ id: z.uuid() });

/**
 * Shared body for the four near-identical add/remove member|manager handlers.
 * Each route only differs in HTTP verb, OpenAPI metadata, the service method
 * called, and a short success-message verb. Keeping the route registrations
 * separate preserves OpenAPI docs; this helper consolidates the body.
 */
type GroupRelationMutation = (config: {
  actor: ReturnType<typeof toAccountsActor>;
  id: string;
  userId?: string;
  groupId?: string;
  serviceAccountId?: string;
}) => Promise<Result<unknown>>;

const handleGroupRelation = async (
  c: Context<AuthContext>,
  groupId: string,
  input: z.infer<typeof GroupMemberInputSchema>,
  mutation: GroupRelationMutation,
  verbPhrase: string,
) => {
  const { type, id: principalId } = input;
  return respond(c, async () => {
    const result = await mutation({
      actor: toAccountsActor(expectPerson(c)),
      id: groupId,
      userId: type === "user" ? principalId : undefined,
      groupId: type === "group" ? principalId : undefined,
      serviceAccountId: type === "service_account" ? principalId : undefined,
    });
    if (!result.ok) return result;
    return ok({
      message: `${type === "user" ? "User" : type === "group" ? "Group" : "Service account"} "${principalId}" ${verbPhrase}.`,
    });
  });
};

/** Group management routes. */
const app = new Hono<AuthContext>()
  // List groups — accessible by all full-account users
  .get(
    "/",
    auth.requireRole("user"),
    describeRoute({
      tags: ["Groups"],
      summary: "List groups",
      description:
        "List groups with pagination and optional search. Use scope=managed, scope=member, or scope=all to choose the current view. " +
        "Personal Linux groups are excluded. Inspect the owning user's Linux identity for diagnostic attributes.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(GroupsListResponseSchema, "Paginated list of groups"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Full account required"),
      },
    }),
    v(
      "query",
      z.object({
        ...PaginationQuerySchema.shape,
        ...SearchQuerySchema.shape,
        scope: z.enum(["managed", "member", "all"]).optional(),
        provider: z.enum(["local", "ipa"]).optional(),
        ids: z
          .string()
          .optional()
          .transform((value) => (value ? value.split(",") : undefined))
          .pipe(z.array(z.uuid()).max(100).optional())
          .describe("Only these groups, comma-separated IDs (at most 100), such as to name the groups a filter holds"),
      }),
    ),
    async (c) => {
      const query = c.req.valid("query");
      const params = parsePagination(query);
      const user = expectPerson(c);

      const groupsPage = await accountsService.group.list({
        pagination: { page: params.page, perPage: params.perPage },
        filter: { search: query.search },
        scope: {
          userId: query.scope === "all" ? undefined : user.id,
          mode: query.scope ?? "member",
          provider: query.provider,
          ids: query.ids,
        },
      });

      const managed = new Set(user.managesGroupIds);
      return respond(
        c,
        ok({
          groups: groupsPage.items.map((group) => ({ ...group, managed: managed.has(group.id) })),
          pagination: createPagination(params, groupsPage.total),
        }),
      );
    },
  )
  .get(
    "/relations",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Groups"],
      summary: "Show group relations",
      description:
        "Show which groups contain which, in levels around one group. Without focus, the group with the most direct relations is the focus. " +
        "Each column lists 10 groups unless its key (u1-u4 for containing groups, d1-d4 for contained groups) is in expand; " +
        "the next level grows only from the groups shown. " +
        "Edges to groups already shown are back edges; closesCycle marks a membership cycle. " +
        "view=list adds the top groups for a tree, 10 unless roots is in expand. " +
        "Names and member counts only, never member names. Personal Linux groups are excluded, so a cycle through one does not show. " +
        "Each kind of edge is read up to 20,000 pairs, a quarter second of server time; truncated and cyclesComplete=false " +
        "(managerCyclesComplete=false for management) mean that read stopped at its limit.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(GroupRelationsSchema, "Group relations"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
        404: jsonResponse(ErrorResponseSchema, "Focus group not found"),
      },
    }),
    v(
      "query",
      z.object({
        focus: z.uuid().optional(),
        selected: z.uuid().optional(),
        depth: GroupRelationDepthSchema.default(2),
        managers: z.enum(["true", "false"]).optional(),
        view: z.enum(["graph", "list"]).default("graph"),
        expand: z
          .string()
          .optional()
          .transform((value) => (value ? value.split(",") : []))
          .pipe(z.array(GroupRelationColumnKeySchema).max(9)),
      }),
    ),
    async (c) => {
      const query = c.req.valid("query");
      return respond(c, () =>
        accountsService.group.relations({
          actor: toAccountsActor(expectPerson(c)),
          focus: query.focus,
          selected: query.selected,
          depth: query.depth,
          managers: query.managers === "true",
          view: query.view,
          expand: query.expand,
          signal: c.req.raw.signal,
        }),
      );
    },
  )
  // Add/remove members — accessible by full-account users (backend/provider enforces permissions)
  .post(
    "/:id/members",
    auth.requireRole("authenticated"),
    auth.requireOAuthScope("write", "admin"),
    describeRoute({
      tags: ["Groups"],
      summary: "Add member to group",
      description:
        "Add a user, group, or active service account of the organization as a local group member. Admins, human group managers, and explicitly granted machine managers can perform this action where allowed.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Member added"),
        400: jsonResponse(ErrorResponseSchema, "Failed to add member"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Group management access required"),
        409: jsonResponse(ErrorResponseSchema, "Local group membership already exists or personal group relationship is unavailable"),
      },
    }),
    v("param", GroupIdParamSchema),
    v("json", GroupMemberInputSchema),
    (c) => {
      // A program with all rights of a person manages what this person manages. Every other one needs a grant of its own.
      if (auth.getCaller(c).person)
        return handleGroupRelation(c, c.req.valid("param").id, c.req.valid("json"), accountsService.group.member.add, "added as member");
      const input = c.req.valid("json");
      return respond(c, async () => {
        const result = await accountsService.group.member.add({
          actor: c.get("actor"),
          id: c.req.valid("param").id,
          requestId: c.req.header("x-request-id"),
          userId: input.type === "user" ? input.id : undefined,
          groupId: input.type === "group" ? input.id : undefined,
          serviceAccountId: input.type === "service_account" ? input.id : undefined,
        });
        return result.ok ? ok({ message: "Group membership updated" }) : result;
      });
    },
  )
  .delete(
    "/:id/members",
    auth.requireRole("authenticated"),
    auth.requireOAuthScope("write", "admin"),
    describeRoute({
      tags: ["Groups"],
      summary: "Remove member from group",
      description:
        "Remove a user, group, or service account member. Admins, human group managers, and explicitly granted machine managers can perform this action where allowed.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Member removed"),
        400: jsonResponse(ErrorResponseSchema, "Failed to remove member"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Group management access required"),
      },
    }),
    v("param", GroupIdParamSchema),
    v("json", GroupMemberInputSchema),
    (c) => {
      // A program with all rights of a person manages what this person manages. Every other one needs a grant of its own.
      if (auth.getCaller(c).person)
        return handleGroupRelation(c, c.req.valid("param").id, c.req.valid("json"), accountsService.group.member.remove, "removed");
      const input = c.req.valid("json");
      return respond(c, async () => {
        const result = await accountsService.group.member.remove({
          actor: c.get("actor"),
          id: c.req.valid("param").id,
          requestId: c.req.header("x-request-id"),
          userId: input.type === "user" ? input.id : undefined,
          groupId: input.type === "group" ? input.id : undefined,
          serviceAccountId: input.type === "service_account" ? input.id : undefined,
        });
        return result.ok ? ok({ message: "Group membership updated" }) : result;
      });
    },
  )
  .post(
    "/:id/managers",
    auth.requireRole("admin"),
    auth.requireOAuthScope("write", "admin"),
    describeRoute({
      tags: ["Groups"],
      summary: "Add manager to group",
      description:
        "Grant management to a user or group, or directly to an active service account of the organization for a local group. Requires administrator access.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Manager added"),
        400: jsonResponse(ErrorResponseSchema, "Failed to add manager"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
        409: jsonResponse(ErrorResponseSchema, "Local group manager already exists or personal group relationship is unavailable"),
      },
    }),
    v("param", GroupIdParamSchema),
    v("json", GroupManagerInputSchema),
    (c) => handleGroupRelation(c, c.req.valid("param").id, c.req.valid("json"), accountsService.group.manager.add, "added as manager"),
  )
  .delete(
    "/:id/managers",
    auth.requireRole("admin"),
    auth.requireOAuthScope("write", "admin"),
    describeRoute({
      tags: ["Groups"],
      summary: "Remove manager from group",
      description: "Revoke a user, group, or direct machine management grant. Requires administrator access.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Manager removed"),
        400: jsonResponse(ErrorResponseSchema, "Failed to remove manager"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
      },
    }),
    v("param", GroupIdParamSchema),
    v("json", GroupManagerInputSchema),
    (c) => handleGroupRelation(c, c.req.valid("param").id, c.req.valid("json"), accountsService.group.manager.remove, "removed as manager"),
  )
  // All routes below require admin role
  .use(auth.requireRole("admin"))
  .post(
    "/",
    describeRoute({
      tags: ["Groups"],
      summary: "Create group",
      description:
        "Create a local or FreeIPA group. Local groups preserve the normalized display text and derive a separate identifier. Local POSIX creation requires enabled Linux identities and assigns its GID atomically.",
      ...requiresAdmin,
      responses: {
        201: jsonResponse(BaseGroupSchema, "Group created successfully"),
        400: jsonResponse(ErrorResponseSchema, "Invalid group name or configuration"),
        409: jsonResponse(ErrorResponseSchema, "Normalized group identifier already exists"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
      },
    }),
    v("json", CreateGroupSchema),
    async (c) => {
      const { provider, name, description, posix } = c.req.valid("json");

      return respond(
        c,
        async (): Promise<Result<BaseGroupResponse>> =>
          accountsService.group.create({
            actor: toAccountsActor(expectPerson(c)),
            provider,
            name,
            description,
            posix,
          }),
        201,
      );
    },
  )
  .delete(
    "/:id",
    describeRoute({
      tags: ["Groups"],
      summary: "Delete group",
      description: "Delete a FreeIPA group by name.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Group deleted successfully"),
        400: jsonResponse(ErrorResponseSchema, "Failed to delete group"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
      },
    }),
    v("param", GroupIdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const group = await accountsService.group.get({ id });
      if (!group) return respond(c, fail(err.notFound("Group not found")));

      return respond(c, async () => {
        const result = await accountsService.group.remove({
          actor: toAccountsActor(expectPerson(c)),
          id,
          provider: group.provider,
        });
        if (!result.ok) return result;
        return ok<MessageResponse>({ message: accountsApiMessages(getLocale(c)).groupDeleted });
      });
    },
  )
  .patch(
    "/:id",
    describeRoute({
      tags: ["Groups"],
      summary: "Update group",
      description: "Update a FreeIPA group's description.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Group updated successfully"),
        400: jsonResponse(ErrorResponseSchema, "Failed to update group"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
      },
    }),
    v("param", GroupIdParamSchema),
    v("json", UpdateGroupSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const { description } = c.req.valid("json");
      const group = await accountsService.group.get({ id });
      if (!group) return respond(c, fail(err.notFound("Group not found")));

      return respond(c, async () => {
        const result = await accountsService.group.update({
          actor: toAccountsActor(expectPerson(c)),
          id,
          provider: group.provider,
          description,
        });
        if (!result.ok) return result;
        return ok<MessageResponse>({ message: accountsApiMessages(getLocale(c)).groupUpdated });
      });
    },
  )
  .put(
    "/:id/posix",
    describeRoute({
      tags: ["Groups"],
      summary: "Convert group to POSIX",
      description:
        "Assign a stable GID to a local or FreeIPA group. Local assignment requires enabled Linux identities. This cannot be undone.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(GroupPosixResponseSchema, "Group converted to POSIX"),
        400: jsonResponse(ErrorResponseSchema, "Failed to convert group"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
      },
    }),
    v("param", GroupIdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const group = await accountsService.group.get({ id });
      if (!group) return respond(c, fail(err.notFound("Group not found")));

      return respond(c, async () => {
        const result = await accountsService.group.makePosix({
          actor: toAccountsActor(expectPerson(c)),
          id,
          provider: group.provider,
        });
        if (!result.ok) return result;
        return ok({ message: accountsApiMessages(getLocale(c)).groupConverted, gidNumber: result.data.gidnumber });
      });
    },
  );

export default app;
