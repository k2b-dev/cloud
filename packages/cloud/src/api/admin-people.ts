import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { PeoplePageSchema } from "../contracts";
import { type AuthContext, auth, expectUserBackedActor, jsonResponse, requiresAdmin, respond, v } from "../server";
import { noTransform } from "../server/middleware/no-transform";
import { accountsAppService } from "../services";
import { isPeopleCursor, PEOPLE_GROUPS_MAX, PEOPLE_SEARCH_MAX } from "../services/accounts/people";

const yesNo = z
  .enum(["yes", "no"])
  .optional()
  .transform((value) => (value === undefined ? undefined : value === "yes"));
const list = <T extends z.ZodType<string, string>>(item: T, max: number) =>
  z
    .string()
    .optional()
    .transform((value) => (value ? value.split(",") : undefined))
    .pipe(z.array(item).max(max).optional());

/** Administration › Sign-in › People: the pages of the list after the first, which the server renders. */
export const createAdminPeopleRoutes = (service: Pick<typeof accountsAppService, "people"> = accountsAppService) =>
  new Hono<AuthContext>()
    // names, addresses and group names that other people chose stand beside each other
    .use("*", noTransform())
    .use(auth.requireRole("admin"))
    .get(
      "/",
      describeRoute({
        tags: ["People"],
        summary: "List people, guests and agents",
        description: "Whoever needs an administrator comes first, then everyone by name; a filtered list is by name alone.",
        ...requiresAdmin,
        responses: { 200: jsonResponse(PeoplePageSchema, "One page of the list") },
      }),
      auth.requireOAuthScope("read", "admin"),
      v(
        "query",
        z.object({
          kind: z.enum(["person", "guest", "agent"]).optional(),
          q: z.string().max(PEOPLE_SEARCH_MAX).optional(),
          group: list(z.uuid(), PEOPLE_GROUPS_MAX),
          admin: yesNo,
          status: list(z.enum(["active", "invited", "locked"]), 3),
          seen: z.enum(["last-7d", "last-30d", "older-90d", "never"]).optional(),
          passkey: yesNo,
          source: z.enum(["core", "freeipa"]).optional(),
          after: z.string().max(2000).refine(isPeopleCursor).optional(),
        }),
      ),
      async (c) => {
        const { after, q, group, status, ...query } = c.req.valid("query");
        const actor = expectUserBackedActor(c);
        return respond(c, () =>
          service.people.list({
            actor: { userId: actor.id, uid: actor.uid, roles: actor.roles, provider: actor.provider },
            query: { ...query, search: q?.trim() || undefined, groupIds: group, statuses: status },
            after,
          }),
        );
      },
    );

export default createAdminPeopleRoutes();
