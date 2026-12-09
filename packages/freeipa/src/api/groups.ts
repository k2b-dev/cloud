import {
  type AuthContext,
  auth,
  jsonResponse,
  REQUEST_IDLE_TIMEOUT_MAX_SECONDS,
  REQUEST_IDLE_TIMEOUT_SECONDS,
  rateLimit,
  setRequestTimeout,
  v,
} from "@k2b/cloud/server";
import { type Context, Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import {
  CreateGroupSchema,
  type GroupFailureCode,
  GroupListSchema,
  type GroupResult,
  groupService,
  RelationSchema,
  UpdateGroupSchema,
} from "../backend/groups";

const id = z.string().min(1).max(255);
const params = z.object({ id });
const group = z.object({
  externalId: id,
  handle: z.string(),
  description: z.string().nullable(),
  gidNumber: z.number().nullable(),
  excluded: z.boolean(),
  privateGroup: z.literal(true).optional(),
});
const person = z.object({
  externalId: id,
  handle: z.string(),
  displayName: z
    .string()
    .nullable()
    .describe("From the stored account snapshot; null when the synchronized account has no name, as for people outside the scope"),
});
const ref = z.object({ externalId: id, handle: z.string() });
const member = person.extend({
  via: ref.nullable().describe("null for a direct member; otherwise the group directly inside this group through which the person belongs"),
});
const listed = group.extend({
  members: z.number().int().describe("Effective people, the users `members` returns by default"),
  canManage: z.boolean().describe("Whether the caller may change this group's members, as on the detail route"),
});
const counted = group.extend({ members: z.number().int().describe("Effective people") });
const pending = z.object({ people: z.number(), changes: z.number(), failures: z.array(z.string()), message: z.string().nullable() });
const error = z.object({
  code: z.string(),
  message: z.string(),
  suggestion: z.string().optional(),
  accounts: z.array(z.object({ externalId: id, handle: z.string(), displayName: z.string().nullable() })).optional(),
});
const mutation = z.object({ group, pending, notice: z.string().nullable(), warning: z.string().nullable() });
const statuses: Record<GroupFailureCode, 400 | 403 | 404 | 409 | 503> = {
  forbidden: 403,
  not_owner: 409,
  facts_unavailable: 409,
  not_found: 404,
  directory_limit: 409,
  remove_admin_first: 409,
  unavailable: 503,
  invalid_input: 400,
  handle_taken: 409,
  directory_refused: 409,
  directory_unavailable: 503,
  entry_changed: 409,
};
const describe = (summary: string, schema: z.ZodType) =>
  describeRoute({
    tags: ["FreeIPA Groups"],
    summary,
    responses: {
      200: jsonResponse(schema, summary),
      400: jsonResponse(error, "Invalid input"),
      403: jsonResponse(error, "Insufficient authority"),
      404: jsonResponse(error, "Unknown group"),
      409: jsonResponse(error, "The change is refused; refresh facts or remove administrator authority first"),
      503: jsonResponse(error, "FreeIPA or Core is unavailable; a directory write may already have committed"),
    },
  });
const actorOf = (c: Context<AuthContext>) => {
  const actor = c.get("actor");
  const person = actor.kind === "user" ? actor.user : actor.delegatedUser;
  return person ? { userId: person.id, roles: person.roles } : { userId: "", roles: [] };
};
const respond = <T>(c: Context<AuthContext>, result: GroupResult<T>) =>
  result.ok ? c.json(result.data) : c.json(result.error, statuses[result.error.code]);
const write = async <T>(c: Context<AuthContext>, run: () => Promise<GroupResult<T>>) => {
  setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_MAX_SECONDS);
  try {
    return respond(c, await run());
  } finally {
    setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
  }
};

// App access admits this prefix; route policy admits full users, and every service checks its own authority.
const groups = new Hono<AuthContext>()
  .use("*", rateLimit(), auth.requireRole("user"))
  .get(
    "/",
    describe("List directory groups", z.object({ groups: z.array(listed), next: id.nullable() })),
    v("query", GroupListSchema),
    async (c) => respond(c, await groupService.list(actorOf(c), c.req.valid("query"))),
  )
  .get(
    "/candidates",
    describe(
      "Find directory members or managers; users also match their display name",
      z.object({ items: z.array(z.union([person, group])), next: id.nullable() }),
    ),
    v("query", z.object({ kind: z.enum(["user", "group"]), search: z.string().max(255).optional(), after: id.optional() })),
    async (c) => respond(c, await groupService.candidates(actorOf(c), c.req.valid("query"))),
  )
  .get(
    "/:id",
    describe(
      "Read a directory group",
      z.object({
        group,
        canManage: z.boolean(),
        parents: z.array(ref.extend({ description: z.string().nullable() })).describe("Groups that contain this group directly, by handle"),
        pending,
      }),
    ),
    v("param", params),
    async (c) => respond(c, await groupService.get(actorOf(c), c.req.valid("param").id)),
  )
  .get(
    "/:id/overview",
    describe(
      "Read what the group screen shows of a directory group",
      z.object({
        group,
        canManage: z.boolean(),
        parents: z.array(group).describe("Groups that contain this group directly"),
        contained: z.array(counted).describe("Groups directly inside this group"),
        managers: z.object({ users: z.array(person), groups: z.array(counted), effective: z.array(person) }),
        members: z.object({
          all: z.number().int().describe("Effective people"),
          direct: z.number().int().describe("Direct people"),
          first: z.array(member).describe("The first people of the chosen kind by display name, then handle"),
        }),
        pending,
        access: z
          .union([
            z.object({ grants: z.number(), apps: z.array(z.object({ id: z.string(), manages: z.boolean() })) }),
            z.null(),
            z.literal("unavailable"),
          ])
          .optional()
          .describe("Administrators only: the grants deleting the group removes; null when there are none"),
      }),
    ),
    v("param", params),
    v("query", z.object({ direct: z.enum(["true", "false"]).default("false") })),
    async (c) =>
      respond(c, await groupService.overview(actorOf(c), c.req.valid("param").id, { direct: c.req.valid("query").direct === "true" })),
  )
  .get(
    "/:id/members",
    describe("Read group members", z.object({ users: z.array(member), groups: z.array(group) })),
    v("param", params),
    v("query", z.object({ direct: z.enum(["true", "false"]).default("false") })),
    async (c) => respond(c, await groupService.members(actorOf(c), c.req.valid("param").id, c.req.valid("query").direct === "true")),
  )
  .get(
    "/:id/managers",
    describe(
      "Read direct and effective managers",
      z.object({
        users: z.array(person),
        groups: z.array(group),
        effective: z
          .array(person)
          .describe("Direct managers and members of manager groups, by handle; preserved directory users do not appear"),
      }),
    ),
    v("param", params),
    async (c) => respond(c, await groupService.managers(actorOf(c), c.req.valid("param").id)),
  )
  .get(
    "/:id/access",
    auth.requireRole("admin"),
    describe(
      "Read grants removed when this group is deleted",
      z.object({ grants: z.number(), apps: z.array(z.object({ id: z.string(), manages: z.boolean() })) }).nullable(),
    ),
    v("param", params),
    async (c) => respond(c, await groupService.access(actorOf(c), c.req.valid("param").id)),
  )
  .get("/:id/pending", describe("Read Cloud delivery state, also after deleting the group", pending), v("param", params), async (c) =>
    respond(c, await groupService.pending(actorOf(c), c.req.valid("param").id)),
  )
  .post("/", auth.requireRole("admin"), describe("Create a directory group", mutation), v("json", CreateGroupSchema), (c) =>
    write(c, () => groupService.create(actorOf(c), c.req.valid("json"))),
  )
  .patch(
    "/:id",
    auth.requireRole("admin"),
    describe("Update a group description", mutation),
    v("param", params),
    v("json", UpdateGroupSchema),
    (c) => write(c, () => groupService.update(actorOf(c), c.req.valid("param").id, c.req.valid("json"))),
  )
  .put(
    "/:id/posix",
    auth.requireRole("admin"),
    describe("Make a group POSIX with a FreeIPA-assigned GID", mutation),
    v("param", params),
    (c) => write(c, () => groupService.makePosix(actorOf(c), c.req.valid("param").id)),
  )
  .delete("/:id", auth.requireRole("admin"), describe("Delete a directory group and its Cloud grants", mutation), v("param", params), (c) =>
    write(c, () => groupService.remove(actorOf(c), c.req.valid("param").id)),
  )
  .post(
    "/:id/members",
    describe("Add a member as administrator or effective manager", mutation),
    v("param", params),
    v("json", RelationSchema),
    (c) => write(c, () => groupService.addMember(actorOf(c), c.req.valid("param").id, c.req.valid("json"))),
  )
  .delete(
    "/:id/members",
    describe("Remove a member as administrator or effective manager", mutation),
    v("param", params),
    v("json", RelationSchema),
    (c) => write(c, () => groupService.removeMember(actorOf(c), c.req.valid("param").id, c.req.valid("json"))),
  )
  .post(
    "/:id/managers",
    auth.requireRole("admin"),
    describe("Add a directory group manager", mutation),
    v("param", params),
    v("json", RelationSchema),
    (c) => write(c, () => groupService.addManager(actorOf(c), c.req.valid("param").id, c.req.valid("json"))),
  )
  .delete(
    "/:id/managers",
    auth.requireRole("admin"),
    describe("Remove a directory group manager", mutation),
    v("param", params),
    v("json", RelationSchema),
    (c) => write(c, () => groupService.removeManager(actorOf(c), c.req.valid("param").id, c.req.valid("json"))),
  );

export default groups;
