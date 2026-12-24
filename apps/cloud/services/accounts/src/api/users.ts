import { randomUUID } from "node:crypto";
import {
  AppDeviceViewSchema,
  IpaProfileFieldsSchema,
  PwaDeviceViewSchema,
  UpdateAvatarResponseSchema,
  UpdateAvatarSchema,
  UserDirectoryEntrySchema,
  UserSchema,
} from "@k2b/cloud/contracts";
import { type AuthContext, auth, getLocale, getTimeZone, jsonResponse, requiresAdmin, respond, v } from "@k2b/cloud/server";
import { AppApprovalError, accountsAppService as accountsService, appApproval, logger, PwaError, pwaDevices } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { app as accountsApp } from "@/config";
import {
  CreateUserResponseSchema,
  CreateUserSchema,
  createPagination,
  ErrorResponseSchema,
  MessageResponseSchema,
  PaginationQuerySchema,
  PaginationResponseSchema,
  parsePagination,
  SearchQuerySchema,
} from "@/contracts";
import { directoryQueryOf, legacyUsersParams, parseUsersAddress, usersQuery } from "@/frontend/users/query";
import { createAccountsNotificationSender } from "@/notifications";
import { expectUserBackedActor, toAccountsActor } from "@/shared/actor";
import { accountsApiMessages } from "./messages";

const log = logger("accounts:admin:users");
const notificationSender = createAccountsNotificationSender(accountsApp.notifications);
const UserIdParamSchema = z.object({ id: z.uuid() });
const UserDeviceParamSchema = z.object({ id: z.uuid(), deviceId: z.uuid() });
const UserDevicesResponseSchema = z.object({ devices: z.array(AppDeviceViewSchema) });
const UserAppDevicesResponseSchema = z.object({ devices: z.array(PwaDeviceViewSchema) });
const AppDeviceRemovalResponseSchema = z.object({
  revoked: z
    .boolean()
    .describe("True only for the call that removed the device; repeating the call answers false until the removed device is purged"),
});

// Admin PATCH accepts the same profile fields plus `mail`. Defined standalone
// rather than `UpdateProfileSchema.extend(...)` so its refinement can treat
// `mail` as a valid sole field — the inherited refine otherwise rejects
// mail-only payloads.
const AdminUpdateUserSchema = z
  .object({
    givenname: z.string().min(1).max(120).optional(),
    sn: z.string().min(1).max(120).optional(),
    displayName: z.string().min(1).max(160).optional(),
    mail: z
      .email()
      .nullable()
      .optional()
      .describe("Email address. `null` removes it from a local full account while the installation allows accounts without email."),
    ipa: IpaProfileFieldsSchema.optional(),
  })
  .refine(
    (data) =>
      data.givenname !== undefined ||
      data.sn !== undefined ||
      data.displayName !== undefined ||
      data.mail !== undefined ||
      data.ipa !== undefined,
    { message: "At least one profile field must be provided" },
  );

const AdminUpdateResponseSchema = MessageResponseSchema;

const UsersListResponseSchema = z.object({
  users: z.array(UserDirectoryEntrySchema),
  pagination: PaginationResponseSchema,
});

type CreateUserResponse = z.infer<typeof CreateUserResponseSchema>;

const ResetPasswordResponseSchema = z.object({
  message: z.string().describe("Human-readable success message"),
  password: z.string().describe("Temporary password"),
});

const CreateLoginTokenResponseSchema = z.object({
  token: z.string().describe("One-time local login token"),
  magicLink: z.string().describe("Direct magic login URL"),
  expiresInSeconds: z.number().int().positive().describe("Token lifetime in seconds"),
});

const SwitchProviderSchema = z.object({
  provider: z.enum(["local", "ipa"]),
});

const SetAdminSchema = z.object({
  admin: z.boolean(),
});

const NotifyUserSchema = z.object({
  subject: z.string().min(1).max(200).describe("Notification subject"),
  rawHtml: z.string().min(1).max(100_000).describe("HTML content of the notification"),
});

type UserBackedActor = ReturnType<typeof expectUserBackedActor>;
const deviceAdministrator = (actor: UserBackedActor) => ({ userId: actor.id, admin: actor.roles.includes("admin") });

/** Runs a device operation for an existing account and maps device-service refusals to the Accounts error contract. */
const userDeviceResult = async <T>(
  id: string,
  run: () => Promise<T>,
): Promise<
  Result<T> | { ok: false; error: string; code: "UNAVAILABLE"; status: 503 } | { ok: false; error: string; code: "LAST_ADMIN"; status: 409 }
> => {
  if (!(await accountsService.user.getMinimal({ id }))) return fail(err.notFound("User"));
  try {
    return ok(await run());
  } catch (error) {
    if (!(error instanceof AppApprovalError) && !(error instanceof PwaError)) throw error;
    if (error instanceof AppApprovalError && error.code === "LAST_ADMIN")
      return {
        ok: false,
        error: "Keep another active administrator with a configured sign-in method and no expiry date.",
        code: "LAST_ADMIN",
        status: 409,
      };
    if (error.status === 403) return fail(err.forbidden("Admin access required"));
    if (error.status === 404) return fail(err.notFound("Device"));
    // An invalid stored app sign-in configuration, such as app.url, is not a server fault.
    if (error.status === 503) return { ok: false, error: "App sign-in is unavailable", code: "UNAVAILABLE", status: 503 };
    throw error;
  }
};

/**
 * A URL that names the current hash (`?rev=`) never changes its bytes and is cached for good; any other request, such
 * as an agent's robot linked without a hash, revalidates against the ETag. SVG avatars are drawn from fixed shapes and
 * still get a policy that forbids scripts and external loads.
 */
const avatarHeaders = (avatarHash: string, contentType: string, byteLength: number, rev: string | undefined) => ({
  "Cache-Control": rev === avatarHash ? "private, max-age=31536000, immutable" : "private, no-cache",
  "Content-Length": String(byteLength),
  "Content-Type": contentType,
  ETag: `"${avatarHash}"`,
  Vary: "Cookie, Authorization",
  "X-Content-Type-Options": "nosniff",
  ...(contentType === "image/svg+xml" ? { "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox" } : {}),
});

const logAdminMutation = (params: {
  actor: { id: string; uid: string };
  target: { id: string; uid: string; provider: string; profile: string; storedAdmin: boolean };
  nextAdmin: boolean;
  reason: string;
}) => {
  log.warn(params.nextAdmin ? "Administrator access granted" : "Administrator access revoked", {
    actorUserId: params.actor.id,
    actorUid: params.actor.uid,
    targetUserId: params.target.id,
    targetUid: params.target.uid,
    targetProvider: params.target.provider,
    targetProfile: params.target.profile,
    previousAdmin: params.target.storedAdmin,
    nextAdmin: params.nextAdmin,
    reason: params.reason,
  });
};

// Admin-only user management routes. Self-service (/me) lives in core at
// /api/me/*; this file is strictly third-party administration.
const app = new Hono<AuthContext>()
  .get(
    "/:id/avatar",
    auth.requireRole("authenticated"),
    auth.requireUser(),
    describeRoute({
      tags: ["Users"],
      summary: "Get user avatar",
      description:
        "Return the picture a person or service account shows: a photo, or a built avatar as SVG. A person showing initials has no picture (404). Service accounts always have one: their photo or their robot. Profile pictures are visible to user-backed authenticated actors.",
      responses: {
        200: { description: "Avatar image" },
        304: { description: "Avatar image not modified" },
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "User-backed actor required"),
        404: jsonResponse(ErrorResponseSchema, "Avatar not found"),
      },
    }),
    v("param", UserIdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const avatar = await accountsService.user.getAvatar({ id });
      if (!avatar) return c.json({ message: "Avatar not found" }, 404);

      const etag = `"${avatar.hash}"`;
      const headers = avatarHeaders(avatar.hash, avatar.contentType, avatar.bytes.length, c.req.query("rev"));
      if (c.req.header("if-none-match") === etag) {
        return new Response(null, { status: 304, headers });
      }
      const body = new Uint8Array(avatar.bytes);
      return new Response(body.buffer, { status: 200, headers });
    },
  )
  .use(auth.requireRole("admin"))
  .get(
    "/",
    describeRoute({
      tags: ["Users"],
      summary: "List users",
      description:
        "List accounts with pagination, filters and sort, as the user list of Accounts reads its address. " +
        "q searches uid, display name, first/last name, and email (search is its old name). " +
        "role=admin,member,guest; member-of=<group ids> (direct members, personal Linux groups left out); " +
        "status=active,invited,expired (invited: never signed in); login=last-7d|last-30d|older-90d|never or YYYY-MM-DD..YYYY-MM-DD " +
        "in the caller's time zone; passkey=yes|no; provider=local|ipa; sort=name.asc|name.desc|login.desc|login.asc. " +
        "duplicate=yes|no (whose email address another account shares); sort also takes mail.asc|mail.desc. " +
        "profile=user|guest is the old name of role=admin,member and role=guest. A value the list cannot hold is refused with 400. " +
        "This list holds people only; GET /api/accounts/accounts lists people, agents and API key accounts.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(UsersListResponseSchema, "Paginated list of users"),
        400: jsonResponse(ErrorResponseSchema, "A filter value the list cannot hold"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
      },
    }),
    v(
      "query",
      z.object({
        ...PaginationQuerySchema.shape,
        ...SearchQuerySchema.shape,
        q: z.string().optional(),
        role: z.string().optional(),
        "member-of": z.string().optional(),
        status: z.string().optional(),
        login: z.string().optional(),
        passkey: z.enum(["yes", "no"]).optional(),
        provider: z.enum(["local", "ipa"]).optional(),
        duplicate: z.enum(["yes", "no"]).optional(),
        profile: z.enum(["user", "guest"]).optional(),
        sort: z.string().optional(),
      }),
    ),
    async (c) => {
      const pagination = parsePagination(c.req.valid("query"));
      const raw = new URL(c.req.url).searchParams;
      const params = legacyUsersParams(raw) ?? raw;
      // The API pages with its own `page` and `per_page`; the list page's own page limit does not apply here.
      params.delete("per_page");
      params.delete("page");
      // The list arranges groups on its page; the API returns the users of the page and ignores the grouping.
      params.delete("group");
      const address = parseUsersAddress(usersQuery(getLocale(c)), params);
      const refused = address.issues.filter((issue) => issue.code !== "unknown");
      // people only: a kind the list holds besides people belongs to GET /api/accounts/accounts
      const kinds = address.state.filters.kind;
      if (kinds && kinds.some((kind) => kind !== "person")) refused.push({ code: "invalid", param: "kind", value: kinds.join(",") });
      if (refused.length > 0)
        return c.json({ message: `Invalid list parameters: ${refused.map((issue) => issue.param || issue.code).join(", ")}` }, 400);

      const { kinds: _kinds, ...query } = directoryQueryOf(address.state, getTimeZone(c));
      const result = await accountsService.user.directory({
        actor: toAccountsActor(expectUserBackedActor(c)),
        ...query,
        pagination: { page: pagination.page, perPage: pagination.perPage },
      });
      if (!result.ok) return respond(c, result);

      return respond(
        c,
        ok({
          users: result.data.items,
          pagination: createPagination(pagination, result.data.total),
        }),
      );
    },
  )
  .get(
    "/:id",
    describeRoute({
      tags: ["Users"],
      summary: "Get user",
      description: "Return the full user resource including IPA-specific fields and group memberships.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(UserSchema, "User"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
        404: jsonResponse(ErrorResponseSchema, "User not found"),
        500: jsonResponse(ErrorResponseSchema, "FreeIPA service account unavailable"),
      },
    }),
    v("param", UserIdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      return respond(c, async () => {
        const user = await accountsService.user.get({ id });
        if (!user) return fail(err.notFound("User not found"));
        return ok(user);
      });
    },
  )
  .post(
    "/",
    describeRoute({
      tags: ["Users"],
      summary: "Create user",
      description:
        "Create a new account. FreeIPA-backed accounts get a temporary password; local accounts use magic-link login. A local full account may omit `email` while `user.local_email_optional` is on; it then signs in with a paired app or a passkey.",
      ...requiresAdmin,
      responses: {
        201: jsonResponse(CreateUserResponseSchema, "User created successfully"),
        400: jsonResponse(ErrorResponseSchema, "Invalid input or user creation failed"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
      },
    }),
    v("json", CreateUserSchema),
    async (c) => {
      const data = c.req.valid("json");
      const adminUser = expectUserBackedActor(c);

      return respond(
        c,
        async () => {
          const result: Result<CreateUserResponse> = await accountsService.user.create({
            actor: toAccountsActor(adminUser),
            data,
            processedBy: adminUser.id,
            notificationSender,
            locale: getLocale(c),
          });
          if (!result.ok) return result;
          if (data.provider === "local" && data.profile === "user" && data.admin) {
            log.warn("Local admin created", {
              actorUserId: adminUser.id,
              actorUid: adminUser.uid,
              targetUserId: result.data.id,
              targetUid: result.data.uid,
              targetProvider: "local",
              targetProfile: "user",
              previousAdmin: false,
              nextAdmin: true,
              reason: "create_local_admin",
            });
          }
          return result;
        },
        201,
      );
    },
  )
  .patch(
    "/:id",
    describeRoute({
      tags: ["Users"],
      summary: "Update user",
      description: "Update an account's profile fields (admin only).",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(AdminUpdateResponseSchema, "User updated"),
        400: jsonResponse(ErrorResponseSchema, "Failed to update user"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
      },
    }),
    v("param", UserIdParamSchema),
    v("json", AdminUpdateUserSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const data = c.req.valid("json");

      return respond(c, async () => {
        const result = await accountsService.user.update({ actor: toAccountsActor(expectUserBackedActor(c)), id, data });
        if (!result.ok) return result;
        return ok({ message: accountsApiMessages(getLocale(c)).userUpdated });
      });
    },
  )
  .put(
    "/:id/avatar",
    describeRoute({
      tags: ["Users"],
      summary: "Update user avatar",
      description: "Store a small profile picture for an account (admin only). Avatars are visible to user-backed authenticated actors.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(UpdateAvatarResponseSchema, "Avatar updated"),
        400: jsonResponse(ErrorResponseSchema, "Failed to update avatar"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
        404: jsonResponse(ErrorResponseSchema, "User not found"),
      },
    }),
    v("param", UserIdParamSchema),
    v("json", UpdateAvatarSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const data = c.req.valid("json");
      return respond(c, async () => {
        const result = await accountsService.user.setAvatar({
          actor: toAccountsActor(expectUserBackedActor(c)),
          id,
          dataUrl: data.dataUrl,
        });
        if (!result.ok) return result;
        return ok({ message: accountsApiMessages(getLocale(c)).avatarUpdated, avatarHash: result.data.avatarHash });
      });
    },
  )
  .delete(
    "/:id/avatar",
    describeRoute({
      tags: ["Users"],
      summary: "Delete user avatar",
      description: "Remove an account profile picture (admin only).",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Avatar deleted"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
        404: jsonResponse(ErrorResponseSchema, "User not found"),
      },
    }),
    v("param", UserIdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      return respond(c, async () => {
        const result = await accountsService.user.clearAvatar({ actor: toAccountsActor(expectUserBackedActor(c)), id });
        if (!result.ok) return result;
        return ok({ message: accountsApiMessages(getLocale(c)).avatarDeleted });
      });
    },
  )
  .post(
    "/:id/password-reset",
    describeRoute({
      tags: ["Users"],
      summary: "Reset user password",
      description:
        "Reset a FreeIPA user's password to a temporary generated password (admin only). Ends every sign-in of that user; Cloud Login devices stay paired. The user will be forced to change it on next login.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(ResetPasswordResponseSchema, "Password reset"),
        400: jsonResponse(ErrorResponseSchema, "Failed to reset password"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
      },
    }),
    v("param", UserIdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const actor = expectUserBackedActor(c);

      return respond(c, async () => {
        const targetUser = await accountsService.user.getMinimal({ id });
        if (!targetUser) return fail(err.notFound("User not found"));
        const result = await accountsService.user.resetPassword({
          actor: toAccountsActor(actor),
          id,
        });
        if (!result.ok) return result;
        log.warn("Admin reset FreeIPA password", {
          actorUserId: actor.id,
          actorUid: actor.uid,
          targetUserId: targetUser.id,
          targetUid: targetUser.uid,
          targetProvider: targetUser.provider,
          targetProfile: targetUser.profile,
        });
        return ok({ message: accountsApiMessages(getLocale(c)).passwordReset, password: result.data.password });
      });
    },
  )
  .post(
    "/:id/login-token",
    describeRoute({
      tags: ["Users"],
      summary: "Create login token",
      description:
        "Create a one-time local login token for the target local account without sending an email. The token is bound to the account, so it also works for accounts without an email address. The emergency `admin` account is refused; use `ADMIN_LOGIN_TOKEN` for it.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(CreateLoginTokenResponseSchema, "Login token created"),
        400: jsonResponse(ErrorResponseSchema, "Failed to create login token"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required, or the target is the emergency admin account"),
        404: jsonResponse(ErrorResponseSchema, "User not found"),
      },
    }),
    v("param", UserIdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const actor = expectUserBackedActor(c);
      return respond(c, async () => {
        const targetUser = await accountsService.user.getMinimal({ id });
        if (!targetUser) return fail(err.notFound("User not found"));
        const result = await accountsService.user.createLoginToken({ actor: toAccountsActor(actor), id });
        if (!result.ok) return result;
        log.warn("Admin created local login token", {
          actorUserId: actor.id,
          actorUid: actor.uid,
          targetUserId: targetUser.id,
          targetUid: targetUser.uid,
          targetProvider: targetUser.provider,
          targetProfile: targetUser.profile,
        });
        return ok(result.data);
      });
    },
  )
  .put(
    "/:id/admin",
    describeRoute({
      tags: ["Users"],
      summary: "Set account administrator access",
      description:
        "Grant or revoke administrator access when Core owns the decision. Guest accounts and source-managed authority are refused.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Admin access updated"),
        400: jsonResponse(ErrorResponseSchema, "Failed to update admin access"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
      },
    }),
    v("param", UserIdParamSchema),
    v("json", SetAdminSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const actor = expectUserBackedActor(c);
      return respond(c, async () => {
        const targetUser = await accountsService.user.getMinimal({ id });
        if (!targetUser) return fail(err.notFound("User not found"));
        const { admin } = c.req.valid("json");
        const result = await accountsService.user.setAdmin({ actor: toAccountsActor(actor), id, admin });
        if (!result.ok) return result;
        logAdminMutation({
          actor,
          target: targetUser,
          nextAdmin: admin,
          reason: "manual_set_admin",
        });
        return ok({ message: admin ? "Administrator access granted." : "Administrator access revoked." });
      });
    },
  )
  .put(
    "/:id/provider",
    describeRoute({
      tags: ["Users"],
      summary: "Switch account provider",
      description: "Switch an existing account between the local and FreeIPA providers while preserving the local identity row.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Provider switched"),
        400: jsonResponse(ErrorResponseSchema, "Failed to switch provider"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
      },
    }),
    v("param", UserIdParamSchema),
    v("json", SwitchProviderSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const { provider } = c.req.valid("json");

      return respond(c, async () => {
        const actor = expectUserBackedActor(c);
        const targetUser = await accountsService.user.getMinimal({ id });
        if (!targetUser) return fail(err.notFound("User not found"));
        const result = await accountsService.user.switchProvider({
          actor: toAccountsActor(actor),
          id,
          provider,
        });
        if (!result.ok) return result;
        if (provider === "ipa" && targetUser.provider === "local" && targetUser.storedAdmin) {
          logAdminMutation({
            actor,
            target: targetUser,
            nextAdmin: false,
            reason: "switch_to_ipa",
          });
        }
        return ok({ message: `Account provider switched to ${provider}.` });
      });
    },
  )
  .put(
    "/:id/expiry",
    describeRoute({
      tags: ["Users"],
      summary: "Set account expiry",
      description: "Set or remove the account expiration date for an account (admin only).",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Account expiry updated"),
        400: jsonResponse(ErrorResponseSchema, "Failed to update expiry"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
      },
    }),
    v(
      "json",
      z.object({
        expiryDate: z.string().nullable().describe("ISO date or date-time string, or null to remove expiry"),
      }),
    ),
    v("param", UserIdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const { expiryDate } = c.req.valid("json");
      const actor = expectUserBackedActor(c);

      return respond(c, async () => {
        const result = await accountsService.user.setExpiry({
          actor: toAccountsActor(actor),
          id,
          expiryDate,
        });
        if (!result.ok) return result;
        return ok({
          message: expiryDate ? "Account expiry set." : "Account expiry removed.",
        });
      });
    },
  )
  .put(
    "/:id/profile",
    describeRoute({
      tags: ["Users"],
      summary: "Set local account profile",
      description: "Switch a local account between the user and guest profiles.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Account profile updated"),
        400: jsonResponse(ErrorResponseSchema, "Failed to update profile"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
      },
    }),
    v("param", UserIdParamSchema),
    v("json", z.object({ profile: z.enum(["user", "guest"]) })),
    async (c) => {
      const { id } = c.req.valid("param");
      const { profile } = c.req.valid("json");
      return respond(c, async () => {
        const actor = expectUserBackedActor(c);
        const targetUser = await accountsService.user.getMinimal({ id });
        if (!targetUser) return fail(err.notFound("User not found"));
        const result = await accountsService.user.setProfile({
          actor: toAccountsActor(actor),
          id,
          profile,
        });
        if (!result.ok) return result;
        if (profile === "guest" && targetUser.provider === "local" && targetUser.storedAdmin) {
          logAdminMutation({
            actor,
            target: targetUser,
            nextAdmin: false,
            reason: "demote_to_guest",
          });
        }
        return ok({ message: `Local account switched to ${profile}.` });
      });
    },
  )
  .post(
    "/:id/notifications",
    describeRoute({
      tags: ["Users"],
      summary: "Send notification to user",
      description: "Send an email notification to the target user (admin only).",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Notification sent"),
        400: jsonResponse(ErrorResponseSchema, "Failed to send notification"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
        404: jsonResponse(ErrorResponseSchema, "User not found"),
      },
    }),
    v("param", UserIdParamSchema),
    v("json", NotifyUserSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const actor = expectUserBackedActor(c);
      const { subject, rawHtml } = c.req.valid("json");
      return respond(c, async () => {
        const result = await notificationSender.sendAdministrativeMessage({
          idempotencyKey: `admin-message:${randomUUID()}`,
          userId: id,
          subject,
          rawHtml,
          sentBy: actor.id,
          locale: getLocale(c),
        });
        if (result.status === "error" || result.status === "suppressed") {
          return fail(err.badInput("The notification could not be delivered"));
        }
        return ok({ message: accountsApiMessages(getLocale(c)).notificationSent });
      });
    },
  )
  .get(
    "/:id/devices",
    describeRoute({
      tags: ["Users"],
      summary: "List paired sign-in devices",
      description: "List the active devices that can approve sign-ins for this account through app sign-in (admin only).",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(UserDevicesResponseSchema, "Active paired devices"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
        404: jsonResponse(ErrorResponseSchema, "User not found"),
        503: jsonResponse(ErrorResponseSchema, "App sign-in configuration is invalid"),
      },
    }),
    v("param", UserIdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const actor = deviceAdministrator(expectUserBackedActor(c));
      return respond(
        c,
        userDeviceResult(id, async () => ({ devices: await appApproval.listUserDevices(actor, id) })),
      );
    },
  )
  .delete(
    "/:id/devices/:deviceId",
    describeRoute({
      tags: ["Users"],
      summary: "Revoke a paired sign-in device",
      description:
        "Revoke one of the account's paired devices so it can no longer approve sign-ins (admin only). Existing sessions stay valid. Repeating the call succeeds; the user is notified once.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Device revoked"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
        404: jsonResponse(ErrorResponseSchema, "User or device not found"),
        409: jsonResponse(ErrorResponseSchema.extend({ code: z.literal("LAST_ADMIN") }), "Keep a usable administrator"),
        503: jsonResponse(ErrorResponseSchema, "App sign-in configuration is invalid"),
      },
    }),
    v("param", UserDeviceParamSchema),
    async (c) => {
      const { id, deviceId } = c.req.valid("param");
      const actor = expectUserBackedActor(c);
      return respond(
        c,
        userDeviceResult(id, async () => {
          const result = await appApproval.revokeUserDevice(deviceAdministrator(actor), id, deviceId);
          // The revocation is committed; a failed notice must not turn it into an error.
          if (result.revoked)
            await notificationSender
              .sendDeviceRevoked({ deviceId, userId: id, name: result.device.name, sentBy: actor.id, locale: getLocale(c) })
              .catch((error) => log.error("Device revocation notice failed", { targetUserId: id, deviceId, error: String(error) }));
          return { message: accountsApiMessages(getLocale(c)).deviceRevoked };
        }),
      );
    },
  )
  .get(
    "/:id/app-devices",
    describeRoute({
      tags: ["Users"],
      summary: "List devices paired with the Cloud app",
      description:
        "List the account's active devices in the Cloud app (preview) with name, platform, pairing date and last use (admin only). `current` is always false here.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(UserAppDevicesResponseSchema, "Active devices"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
        404: jsonResponse(ErrorResponseSchema, "User not found"),
      },
    }),
    v("param", UserIdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const actor = deviceAdministrator(expectUserBackedActor(c));
      return respond(
        c,
        userDeviceResult(id, async () => ({ devices: await pwaDevices.listUserDevices(actor, id) })),
      );
    },
  )
  .delete(
    "/:id/app-devices/:deviceId",
    describeRoute({
      tags: ["Users"],
      summary: "Remove a device from the Cloud app",
      description:
        "Remove one of the account's devices from the Cloud app (preview) and end its app sessions at once (admin only). The device shows that it was signed out at its next request. Repeating the call succeeds with `revoked: false`; once the removed device is purged, 30 days after removal at the earliest, the call answers 404.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(AppDeviceRemovalResponseSchema, "Device removed, or already removed"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
        404: jsonResponse(ErrorResponseSchema, "User or device not found, or the removed device was purged"),
      },
    }),
    v("param", UserDeviceParamSchema),
    async (c) => {
      const { id, deviceId } = c.req.valid("param");
      const actor = deviceAdministrator(expectUserBackedActor(c));
      return respond(
        c,
        userDeviceResult(id, () => pwaDevices.revokeUserDevice(actor, id, deviceId)),
      );
    },
  )
  .post(
    "/:id/login-link",
    describeRoute({
      tags: ["Users"],
      summary: "Send login link",
      description:
        "Send a local magic login link to the target user's email address. The emergency `admin` account is refused; use `ADMIN_LOGIN_TOKEN` for it. At most 3 links per account and 30 per administrator go out in five minutes.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Login link sent"),
        400: jsonResponse(ErrorResponseSchema, "Failed to send login link"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required, or the target is the emergency admin account"),
        429: jsonResponse(ErrorResponseSchema, "Too many sign-in links for this account or administrator"),
        503: jsonResponse(ErrorResponseSchema, "The sign-in link budget cannot be counted; no link was sent"),
      },
    }),
    v("param", UserIdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      return respond(c, async () => {
        const result = await accountsService.user.sendLoginLink({
          actor: toAccountsActor(expectUserBackedActor(c)),
          id,
          notificationSender,
          locale: getLocale(c),
        });
        if (!result.ok) return result;
        return ok({ message: accountsApiMessages(getLocale(c)).loginLinkSent });
      });
    },
  )
  // Permanent deletion. Demotion (IPA -> local guest) is a separate
  // operation, see POST /:id/demotion below.
  .delete(
    "/:id",
    describeRoute({
      tags: ["Users"],
      summary: "Delete user",
      description: "Permanently delete a user from FreeIPA (if applicable) and local DB.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(MessageResponseSchema, "User deleted"),
        400: jsonResponse(ErrorResponseSchema, "Failed to delete user"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
        404: jsonResponse(ErrorResponseSchema, "User not found"),
      },
    }),
    v("param", UserIdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const actor = expectUserBackedActor(c);

      return respond(c, async () => {
        const result = await accountsService.user.remove({
          id,
          actor: toAccountsActor(actor),
        });
        if (!result.ok) return result;
        return ok({ message: accountsApiMessages(getLocale(c)).userDeleted });
      });
    },
  )
  .post(
    "/:id/demotion",
    describeRoute({
      tags: ["Users"],
      summary: "Demote IPA user to local guest",
      description:
        "Converts an IPA-backed user into a local guest account, preserving the local identity row. Requires admin access and FreeIPA service-account availability.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(MessageResponseSchema, "User demoted to guest"),
        400: jsonResponse(ErrorResponseSchema, "Failed to demote user"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
        404: jsonResponse(ErrorResponseSchema, "User not found"),
      },
    }),
    v("param", UserIdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const actor = expectUserBackedActor(c);

      return respond(c, async () => {
        const result = await accountsService.user.demoteToGuest({
          id,
          actor: toAccountsActor(actor),
        });
        if (!result.ok) return result;
        return ok({ message: accountsApiMessages(getLocale(c)).userDemoted });
      });
    },
  );

export default app;
