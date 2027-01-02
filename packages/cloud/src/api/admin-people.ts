import { err, fail, ok } from "@k2b/stdlib";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { expectUserBackedActor } from "../_internal/acting-user";
import { PeoplePageSchema, PersonRecordSchema } from "../contracts";
import { type AuthContext, auth, getLocale, jsonResponse, requiresAdmin, respond, v } from "../server";
import { noTransform } from "../server/middleware/no-transform";
import { AppApprovalError, accountsAppService, appApproval, PwaError, pwaDevices } from "../services";
import type { AccountsNotificationSender } from "../services/accounts/notification-sender";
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

/** Administration › Sign-in › People: the pages of the list after the first, which the server renders, and the deeds on Core accounts. */
/** The account mails Core sends for these deeds. */
export type AccountMails = Pick<AccountsNotificationSender, "sendLoginLink" | "sendFreeIpaWelcome" | "sendLocalWelcome"> & {
  sendDeviceRevoked: (input: { deviceId: string; userId: string; name: string; sentBy: string; locale?: string }) => Promise<unknown>;
};
const noMails: AccountMails = {
  sendLoginLink: async () => ({ id: "", status: "error" }),
  sendFreeIpaWelcome: async () => ({ id: "", status: "error" }),
  sendLocalWelcome: async () => ({ id: "", status: "error" }),
  sendDeviceRevoked: async () => undefined,
};

const IdSchema = z.object({ id: z.uuid() });
const DaySchema = z.iso.date();
const NamesSchema = {
  givenname: z.string().trim().min(1).max(100),
  sn: z.string().trim().min(1).max(100),
  displayName: z.string().trim().max(200).optional(),
};
const CreatePersonSchema = z.object({
  kind: z.enum(["person", "guest"]),
  ...NamesSchema,
  email: z.email().max(320).optional(),
  /** Absent: the default of the kind; `null`: no end. */
  lastDay: DaySchema.nullable().optional(),
  groupIds: z.array(z.uuid()).max(PEOPLE_GROUPS_MAX).optional(),
  /** The welcome mail with its sign-in guidance. */
  invite: z.boolean().default(true),
});
const EditPersonSchema = z.object({
  kind: z.enum(["person", "guest"]).optional(),
  ...NamesSchema,
  email: z.email().max(320).nullable().optional(),
});
const CreatedSchema = z.object({ id: z.string(), uid: z.string(), invited: z.boolean() });
const TokenSchema = z.object({ token: z.string(), magicLink: z.string(), expiresInSeconds: z.number() });

const actorOf = (c: Context<AuthContext>) => {
  const { id, uid, roles, provider } = expectUserBackedActor(c);
  return { userId: id, uid, roles, provider };
};

export const createAdminPeopleRoutes = (
  service: Pick<typeof accountsAppService, "people" | "user"> = accountsAppService,
  mails: AccountMails = noMails,
  /** Who may enter; tests pass a person of their own. */
  gate: MiddlewareHandler<AuthContext> = auth.requireRole("admin"),
) =>
  new Hono<AuthContext>()
    // names, addresses and group names that other people chose stand beside each other
    .use("*", noTransform())
    .use(gate)
    .get(
      "/",
      describeRoute({
        tags: ["People"],
        summary: "List people, guests and service accounts of the organization",
        description: "Whoever needs an administrator comes first, then everyone by name; a filtered list is by name alone.",
        ...requiresAdmin,
        responses: { 200: jsonResponse(PeoplePageSchema, "One page of the list") },
      }),
      auth.requireOAuthScope("read", "admin"),
      v(
        "query",
        z.object({
          kind: z.enum(["person", "guest", "service_account"]).optional(),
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
    )
    .get(
      "/:id",
      describeRoute({
        tags: ["People"],
        summary: "Show a person, guest or service account",
        description: "The account with the groups it stands in, directly and through others, and its passkeys.",
        ...requiresAdmin,
        responses: { 200: jsonResponse(PersonRecordSchema, "The account") },
      }),
      auth.requireOAuthScope("read", "admin"),
      v("param", IdSchema),
      async (c) => respond(c, () => service.people.record({ actor: actorOf(c), id: c.req.valid("param").id })),
    )
    .post(
      "/",
      describeRoute({
        tags: ["People"],
        summary: "Create a person or a guest",
        description:
          "A Core account with its groups and its last day in one transaction; the welcome mail with its sign-in guidance goes out when asked.",
        ...requiresAdmin,
        responses: { 201: jsonResponse(CreatedSchema, "The new account") },
      }),
      auth.requireOAuthScope("admin"),
      v("json", CreatePersonSchema),
      async (c) => {
        const { kind, email, groupIds, lastDay, invite, ...names } = c.req.valid("json");
        const actor = actorOf(c);
        return respond(
          c,
          async () => {
            const result = await service.user.create({
              actor,
              processedBy: actor.userId,
              notificationSender: mails,
              locale: getLocale(c),
              data: {
                provider: "local",
                profile: kind === "guest" ? "guest" : "user",
                email: email || undefined,
                ...names,
                accountExpires: lastDay === undefined ? undefined : lastDay,
                groupIds,
                autoSendNotification: invite,
              },
            });
            return result.ok ? ok({ id: result.data.id, uid: result.data.uid, invited: result.data.notificationSent }) : result;
          },
          201,
        );
      },
    )
    .patch(
      "/:id",
      describeRoute({
        tags: ["People"],
        summary: "Change a person's names, address or kind",
        description: "Core accounts; FreeIPA keeps its own. `email: null` removes the address where the account may have none.",
        ...requiresAdmin,
        responses: { 200: jsonResponse(z.null(), "Changed") },
      }),
      auth.requireOAuthScope("admin"),
      v("param", IdSchema),
      v("json", EditPersonSchema),
      async (c) => {
        const { id } = c.req.valid("param");
        const { kind, email, ...names } = c.req.valid("json");
        const actor = actorOf(c);
        return respond(c, async () => {
          const updated = await service.user.update({ actor, id, data: { ...names, ...(email === undefined ? {} : { mail: email }) } });
          if (!updated.ok || !kind) return updated;
          return service.user.setProfile({ actor, id, profile: kind === "guest" ? "guest" : "user" });
        });
      },
    )
    .put(
      "/:id/last-day",
      describeRoute({
        tags: ["People"],
        summary: "Set the last day of an account",
        description: "A calendar day (`YYYY-MM-DD`), or `null` for no end. Cloud deletes the account after that day.",
        ...requiresAdmin,
        responses: { 200: jsonResponse(z.null(), "Set") },
      }),
      auth.requireOAuthScope("admin"),
      v("param", IdSchema),
      v("json", z.object({ lastDay: DaySchema.nullable() })),
      async (c) =>
        respond(c, () =>
          service.user.setExpiry({ actor: actorOf(c), id: c.req.valid("param").id, expiryDate: c.req.valid("json").lastDay }),
        ),
    )
    .post(
      "/:id/login-link",
      describeRoute({
        tags: ["People"],
        summary: "Send a sign-in link",
        description: "A one-time link by mail to a Core account with an address.",
        ...requiresAdmin,
        responses: { 200: jsonResponse(z.null(), "Sent") },
      }),
      auth.requireOAuthScope("admin"),
      v("param", IdSchema),
      async (c) =>
        respond(c, () =>
          service.user.sendLoginLink({ actor: actorOf(c), id: c.req.valid("param").id, notificationSender: mails, locale: getLocale(c) }),
        ),
    )
    .post(
      "/:id/login-token",
      describeRoute({
        tags: ["People"],
        summary: "Create a sign-in token",
        description: "A one-time link for the administrator to hand over; no mail goes out.",
        ...requiresAdmin,
        responses: { 200: jsonResponse(TokenSchema, "The token, shown once") },
      }),
      auth.requireOAuthScope("admin"),
      v("param", IdSchema),
      async (c) => {
        c.header("Cache-Control", "no-store");
        return respond(c, () => service.user.createLoginToken({ actor: actorOf(c), id: c.req.valid("param").id }));
      },
    )
    .delete(
      "/:id",
      describeRoute({
        tags: ["People"],
        summary: "Delete an account",
        description: "For good. Its rights pass to no other account.",
        ...requiresAdmin,
        responses: { 200: jsonResponse(z.null(), "Deleted") },
      }),
      auth.requireOAuthScope("admin"),
      v("param", IdSchema),
      async (c) => respond(c, () => service.user.remove({ actor: actorOf(c), id: c.req.valid("param").id })),
    )
    .delete(
      "/:id/devices/:kind/:device",
      describeRoute({
        tags: ["People"],
        summary: "Remove a device of an account",
        description:
          "`confirming`: a device that confirms sign-ins (the person hears of it); `app`: a phone or tablet with the Cloud app, whose app sessions end.",
        ...requiresAdmin,
        responses: { 200: jsonResponse(z.null(), "Removed, or removed already") },
      }),
      auth.requireOAuthScope("admin"),
      v("param", z.object({ id: z.uuid(), kind: z.enum(["confirming", "app"]), device: z.uuid() })),
      async (c) => {
        const { id, kind, device } = c.req.valid("param");
        const user = expectUserBackedActor(c);
        const admin = { userId: user.id, admin: user.roles.includes("admin") };
        return respond(c, async () => {
          try {
            if (kind === "app") {
              await pwaDevices.revokeUserDevice(admin, id, device);
              return ok(null);
            }
            const result = await appApproval.revokeUserDevice(admin, id, device);
            // the removal is committed; a notice that fails does not turn it into an error
            if (result.revoked)
              await mails
                .sendDeviceRevoked({ deviceId: device, userId: id, name: result.device.name, sentBy: user.id, locale: getLocale(c) })
                .catch(() => undefined);
            return ok(null);
          } catch (error) {
            if (!(error instanceof AppApprovalError) && !(error instanceof PwaError)) throw error;
            if (error.status === 403) return fail(err.forbidden("Admin access required"));
            if (error.status === 404) return fail(err.notFound("Device"));
            return fail(err.unavailable("App sign-in is unavailable"));
          }
        });
      },
    );

export default createAdminPeopleRoutes();
