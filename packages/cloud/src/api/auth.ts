import { type Context, Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { env } from "../config";
import { ChangeExpiredPasswordSchema } from "../contracts";
import { coreUserEventPublisher } from "../events/core-user-created";
import { sql } from "../runtime/clients";
import { type AuthContext, auth, getLocale, jsonResponse, rateLimit, respond, v } from "../server";
import { accounts, audit, authFlows, getFreeIpaConfig, logger, webauthn } from "../services";
import { isAccountCategoryAllowed } from "../services/account-category-policy";
import type { AuthNotificationSender } from "../services/auth-flows/notification-sender";
import { legalConsent } from "../services/legal-consent";
import { EMERGENCY_ADMIN_UID } from "../services/providers/local/constants";
import { SessionAccountMismatchError, SessionEpochChangedError } from "../services/session";
import * as categorySettings from "../services/settings";
import { publicCloudOrigin } from "../shared/app-url";

import { accountMismatchResponse, confirmationRecoveryResponse } from "./auth/account-mismatch";

const log = logger("auth");

import { ErrorResponseSchema, MessageResponseSchema } from "../contracts";
import {
  AdminLoginSchema,
  AuthResponseSchema,
  EmailLoginSchema,
  LoginSchema,
  PasswordChangeAuthResponseSchema,
  PasswordResetCompleteSchema,
  PasswordResetRequestSchema,
  VerifyPasskeyAuthenticationSchema,
  VerifyTokenSchema,
} from "./auth/schemas";

const jsonError = (c: Context, message: string, status: 400 | 401 | 500 | 503) => c.json({ message }, status);

/** Authentication routes: login, logout. */
export const createAuthRoutes = (notificationSender: AuthNotificationSender) =>
  new Hono<AuthContext>()
    .onError((error, c) => {
      if (error instanceof SessionAccountMismatchError) return accountMismatchResponse(c);
      throw error;
    })
    .use(rateLimit())
    .use(async (c, next) => {
      if (
        c.req.header("X-Cloud-Reauthenticate") === "1" &&
        ["/admin-login", "/change-expired-password", "/password-reset/complete"].some((path) => c.req.path.endsWith(path))
      )
        return confirmationRecoveryResponse(c);
      return next();
    })
    .post(
      "/legal-consent",
      describeRoute({ tags: ["Auth"], summary: "Explicitly accept terms after sign-in; unlock the pending session" }),
      v("json", z.object({ accepted: z.literal(true), version: z.string().regex(/^[a-f0-9]{64}$/) }).strict()),
      async (c) => {
        const issuer = await categorySettings.get<string>("app.url");
        if (c.req.header("Origin") !== publicCloudOrigin(issuer)) return c.json({ code: "FORBIDDEN" }, 403);
        await legalConsent.accept(c, c.req.valid("json").version);
        return c.body(null, 204);
      },
    )
    .post(
      "/login",
      describeRoute({
        tags: ["Auth"],
        summary: "Login via FreeIPA",
        description:
          "Authenticate with FreeIPA username and password. Returns a session token and sets a session cookie. A failure carries its stable reason as `code` (such as `invalid_credentials`, `account_locked` or `sync_unavailable`) beside an English `message`.",
        responses: {
          200: jsonResponse(AuthResponseSchema, "Login successful"),
          401: jsonResponse(ErrorResponseSchema, "Invalid username or password"),
          409: jsonResponse(ErrorResponseSchema, "Signed out everywhere while signing in; sign in again"),
          503: jsonResponse(ErrorResponseSchema, "FreeIPA unavailable"),
        },
      }),
      v("json", LoginSchema),
      async (c) => {
        const { username, password, acceptedAgb: _ } = c.req.valid("json");
        if (!(await getFreeIpaConfig()).enabled) {
          return c.json({ message: "FreeIPA is disabled." }, 400);
        }

        const loginResult = await authFlows.ipa.login({ username, password });
        if (!loginResult.ok && loginResult.reason === "password_expired") {
          log.info("Login failed", { uid: loginResult.uid, reason: "password_expired" });
          return c.json({ message: "Password expired", passwordExpired: true, ipaUid: loginResult.uid }, 401);
        }
        if (!loginResult.ok) {
          log.info("Login failed", {
            uid: username,
            reason: loginResult.reason,
          });
          // `code` is the stable reason (such as `invalid_credentials`): the page says it in its own language.
          return c.json({ message: loginResult.message, code: loginResult.reason }, loginResult.status);
        }

        // Issue through the configured migration gate (legacy opaque or JWT family).
        let sessionToken: string;
        try {
          sessionToken = await auth.session.create(c, loginResult.userId, {
            method: "password",
            notify: notificationSender.sendNewBrowserSignIn,
            authEpoch: loginResult.authEpoch,
          });
        } catch (error) {
          if (error instanceof SessionEpochChangedError)
            return c.json({ message: "You were signed out everywhere while signing in. Sign in again." }, 409);
          throw error;
        }

        log.info("Login successful", { uid: loginResult.user.uid });
        return c.json({
          session_token: sessionToken,
          user: loginResult.user,
        });
      },
    )
    .post(
      "/passkeys/authentication/start",
      describeRoute({
        tags: ["Auth"],
        summary: "Start passkey login",
        description: "Create WebAuthn authentication options for passkey sign-in.",
        responses: {
          200: jsonResponse(z.unknown(), "Passkey authentication options"),
          400: jsonResponse(ErrorResponseSchema, "Passkey login is not available"),
        },
      }),
      async (c) => respond(c, webauthn.beginAuthentication()),
    )
    .post(
      "/passkeys/authentication/verify",
      describeRoute({
        tags: ["Auth"],
        summary: "Verify passkey login",
        description: "Verify a WebAuthn authentication response and create a normal Cloud session.",
        responses: {
          200: jsonResponse(AuthResponseSchema, "Passkey login successful"),
          401: jsonResponse(ErrorResponseSchema, "Passkey verification failed"),
        },
      }),
      v("json", VerifyPasskeyAuthenticationSchema),
      async (c) => {
        const result = await webauthn.finishAuthentication({
          response: c.req.valid("json").response as never,
        });
        if (!result.ok) {
          const status = result.error.status;
          return c.json({ message: result.error.message, code: result.error.code }, status);
        }

        const sessionToken = await auth.session.create(c, result.data.user.id, {
          method: "passkey",
          notify: notificationSender.sendNewBrowserSignIn,
        });
        log.info("Passkey login successful", { uid: result.data.user.uid });
        return c.json({ session_token: sessionToken, user: result.data.user });
      },
    )
    .post(
      "/logout",
      describeRoute({
        tags: ["Auth"],
        summary: "Logout",
        description:
          "Idempotent: clears the session cookie and revokes the current credential if present. No authentication required. An optional X-Cloud-Logout-User header binds revocation to that user UUID (or none) without writing the shared browser cookie; a changed account returns 409 without revocation. With it, an optional X-Cloud-Logout-Session header also binds revocation to that session id; a newer sign-in returns 409.",
        parameters: [
          { in: "header", name: "X-Cloud-Logout-User", required: false, schema: { type: "string" } },
          { in: "header", name: "X-Cloud-Logout-Session", required: false, schema: { type: "string" } },
        ],
        responses: {
          200: jsonResponse(MessageResponseSchema, "Session invalidated"),
          400: jsonResponse(ErrorResponseSchema, "Invalid expected account"),
          409: jsonResponse(ErrorResponseSchema, "Browser account changed"),
        },
      }),
      async (c) => {
        const expected = c.req.header("x-cloud-logout-user");
        if (expected !== undefined && expected !== "none" && !z.string().uuid().safeParse(expected).success)
          return c.json({ message: "Invalid expected account" }, 400);
        const expectedSession = c.req.header("x-cloud-logout-session");
        if (expectedSession !== undefined && (expected === undefined || !z.string().uuid().safeParse(expectedSession).success))
          return c.json({ message: "Invalid expected account" }, 400);
        if (!(await auth.session.delete(c, expected === "none" ? null : expected, expectedSession)))
          return c.json({ message: "Browser account changed; reload before signing out" }, 409);
        log.info("Logout");
        return c.json({ message: "Logged out" });
      },
    )
    .post(
      "/change-expired-password",
      describeRoute({
        tags: ["Auth"],
        summary: "Change expired password",
        description:
          "Change an expired or temporary password using FreeIPA's change_password endpoint. Ends the account's existing sign-ins before creating the new browser session. When signOutOthersFailed is true, the new browser session is issued and the client retries POST /api/me/sign-ins/sign-out-others. No active session required. For regular password changes of a logged-in user, use POST /api/me/password instead.",
        responses: {
          200: jsonResponse(PasswordChangeAuthResponseSchema, "Password changed and logged in"),
          400: jsonResponse(ErrorResponseSchema, "Failed to change password"),
          409: jsonResponse(ErrorResponseSchema, "Password changed, but signed out everywhere while signing in; sign in again"),
          503: jsonResponse(ErrorResponseSchema, "FreeIPA unavailable"),
        },
      }),
      v("json", ChangeExpiredPasswordSchema),
      async (c) => {
        const { username, currentPassword, newPassword } = c.req.valid("json");
        if (!(await getFreeIpaConfig()).enabled) {
          return c.json({ message: "FreeIPA is disabled." }, 400);
        }

        const changeResult = await authFlows.ipa.changeExpiredPassword({
          username,
          currentPassword,
          newPassword,
        });
        if (!changeResult.ok) {
          if (changeResult.reason === "change_failed") {
            const status = changeResult.status === 503 ? 503 : changeResult.status >= 500 ? 500 : 400;
            return jsonError(c, changeResult.message, status);
          }
          if (changeResult.reason === "password_expired") {
            return c.json({ message: "Password expired", passwordExpired: true }, 401);
          }
          return jsonError(c, changeResult.message, changeResult.status === 401 ? 401 : 400);
        }

        let sessionToken: string;
        try {
          sessionToken = await auth.session.create(c, changeResult.userId, {
            method: "expired_password",
            notify: notificationSender.sendNewBrowserSignIn,
            authEpoch: changeResult.authEpoch,
          });
        } catch (error) {
          if (error instanceof SessionEpochChangedError)
            return c.json(
              { message: "Your password was changed, but you were signed out everywhere while signing in. Sign in again." },
              409,
            );
          throw error;
        }

        log.info("Password changed via expired flow", { uid: username });
        return c.json({ session_token: sessionToken, user: changeResult.user, signOutOthersFailed: changeResult.signOutOthersFailed });
      },
    )
    .post(
      "/email-login",
      describeRoute({
        tags: ["Auth"],
        summary: "Request magic link login",
        description:
          "Request a magic link token for local account sign-in. The `email` field accepts the email address or the username of the account; the link is always sent to the account's email address. The response is the same, and returns equally fast, for existing, unknown and mail-less accounts.",
        responses: {
          200: jsonResponse(MessageResponseSchema, "Request accepted"),
        },
      }),
      v("json", EmailLoginSchema),
      async (c) => {
        const { email, redirectTo, category } = c.req.valid("json");

        authFlows.magicLink.request({ email, redirectTo, category, locale: getLocale(c) }, notificationSender);
        log.info("Magic link requested", { identifier: email });
        return c.json({
          message: "If this account can sign in by email, a sign-in code has been sent. If no message arrives, contact an administrator.",
        });
      },
    )
    .post(
      "/verify-token",
      describeRoute({
        tags: ["Auth"],
        summary: "Verify magic link token",
        description: "Verify a magic link token and create a session.",
        responses: {
          200: jsonResponse(AuthResponseSchema, "Token verified, session created"),
          401: jsonResponse(ErrorResponseSchema, "Invalid or expired token"),
        },
      }),
      v("json", VerifyTokenSchema),
      async (c) => {
        const { token } = c.req.valid("json");

        const verifyResult = await authFlows.magicLink.verify({ token });
        if (!verifyResult.ok) {
          log.info("Token invalid/expired");
          const status = verifyResult.status >= 500 ? 500 : verifyResult.status === 400 ? 400 : 401;
          return jsonError(c, verifyResult.message, status);
        }

        // Create session (no IPA session for email-only users)
        const sessionToken = await auth.session.create(c, verifyResult.userId, {
          method: "email_code",
          // An account created by this sign-in has nobody else to warn.
          notify: verifyResult.createdGuest ? null : notificationSender.sendNewBrowserSignIn,
        });

        if (verifyResult.createdGuest) {
          log.info("Guest user created", {
            email: verifyResult.email,
            uid: verifyResult.user.uid,
          });
        }
        log.info("Token verified", { email: verifyResult.email });
        return c.json({ session_token: sessionToken, user: verifyResult.user });
      },
    )
    .post(
      "/password-reset/request",
      describeRoute({
        tags: ["Auth"],
        summary: "Request password reset",
        description:
          "Request a one-time password reset email for an IPA-backed account. The response is the same, and returns equally fast, for every address to avoid account enumeration.",
        responses: {
          200: jsonResponse(MessageResponseSchema, "Request accepted"),
        },
      }),
      v("json", PasswordResetRequestSchema),
      async (c) => {
        const { email, redirectTo } = c.req.valid("json");

        const result = authFlows.passwordReset.request({ email, redirectTo, locale: getLocale(c) }, notificationSender);
        return c.json({ message: result.message });
      },
    )
    .post(
      "/password-reset/complete",
      describeRoute({
        tags: ["Auth"],
        summary: "Complete password reset",
        description:
          "Use a one-time reset token to first sign the account out everywhere, including unpairing Cloud Login and mobile app devices, then set the password, sign out everywhere again and create the new browser session. If signing out everywhere fails before the change, the password stays unchanged; if it fails after the change, no session is issued. Both answer 500, and a new reset link is required. signOutOthersFailed is false whenever a session is issued.",
        responses: {
          200: jsonResponse(PasswordChangeAuthResponseSchema, "Password reset completed and session created"),
          400: jsonResponse(ErrorResponseSchema, "Password reset failed"),
          401: jsonResponse(ErrorResponseSchema, "Invalid or expired reset token"),
          409: jsonResponse(ErrorResponseSchema, "Password changed, but signed out everywhere while signing in; sign in again"),
          500: jsonResponse(ErrorResponseSchema, "Password reset failed"),
        },
      }),
      v("json", PasswordResetCompleteSchema),
      async (c) => {
        const { token, newPassword } = c.req.valid("json");

        const result = await authFlows.passwordReset.complete({
          token,
          newPassword,
        });
        if (!result.ok) {
          if (result.reason === "policy_failed") {
            return c.json({ message: result.message }, 400);
          }
          const status = result.status >= 500 ? 500 : result.status === 401 ? 401 : 400;
          return jsonError(c, result.message, status);
        }

        let sessionToken: string;
        try {
          sessionToken = await auth.session.create(c, result.userId, {
            method: "password_reset",
            notify: notificationSender.sendNewBrowserSignIn,
            authEpoch: result.authEpoch,
          });
        } catch (error) {
          if (error instanceof SessionEpochChangedError)
            return c.json(
              { message: "Your password was changed, but you were signed out everywhere while signing in. Sign in again." },
              409,
            );
          throw error;
        }
        log.info("Password reset completed", { uid: result.user.uid });
        return c.json({ user: result.user, session_token: sessionToken, signOutOthersFailed: result.signOutOthersFailed });
      },
    )
    .post(
      "/admin-login",
      describeRoute({
        tags: ["Auth"],
        summary: "Admin token login",
        description: "Hidden emergency login using a static token. Creates/ensures the local admin account.",
        responses: {
          200: jsonResponse(AuthResponseSchema, "Login successful"),
          401: jsonResponse(ErrorResponseSchema, "Invalid token"),
          503: jsonResponse(ErrorResponseSchema, "Admin login not configured"),
        },
      }),
      v("json", AdminLoginSchema),
      async (c) => {
        if (!env.ADMIN_LOGIN_TOKEN) {
          return jsonError(c, "Admin login is not configured.", 503);
        }
        const { token, restoreLocalLogin } = c.req.valid("json");
        const a = Buffer.from(token);
        const b = Buffer.from(env.ADMIN_LOGIN_TOKEN);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          log.warn("Admin login failed: invalid token");
          return jsonError(c, "Invalid token.", 401);
        }
        if (!(await isAccountCategoryAllowed({ provider: "local", profile: "user" }))) {
          if (!restoreLocalLogin)
            return c.json(
              {
                message: "Local Login accounts are disabled. Confirm restoring local Login access to use emergency recovery.",
                code: "CATEGORY_RECOVERY_REQUIRED",
              },
              403,
            );
          await sql.begin(async (tx) => {
            await categorySettings.set("user.category.login.enabled", true, tx);
            await audit.record(
              {
                action: "auth.admin-recovery",
                outcome: "allowed",
                actor: { uid: EMERGENCY_ADMIN_UID, provider: "local" },
                target: { type: "setting", id: "user.category.login.enabled" },
                metadata: { restoredLocalLogin: true },
              },
              tx,
            );
          });
          await categorySettings.invalidateSettingsCache(["user.category.login.enabled"]);
          log.warn("Admin recovery restored local Login account access");
        }

        // Ensure the admin user exists and has emergency-admin semantics. The
        // prior `DO NOTHING` could log into a pre-existing `uid='admin'` row that
        // was locally demoted (non-admin local user, or even an IPA row named
        // admin), silently bypassing the intent of the emergency endpoint.
        const convertedDirectoryAccount = await sql.begin(async (tx) => {
          const [previous] = await tx<{ source: string }[]>`SELECT source FROM auth.users WHERE uid=${EMERGENCY_ADMIN_UID} FOR UPDATE`;
          const [created] = await tx<{ id: string; inserted: boolean }[]>`
        INSERT INTO auth.users (uid, source, profile, admin, emergency_admin, given_name, sn, display_name)
        VALUES (${EMERGENCY_ADMIN_UID}, 'core', 'user', true, true, 'Admin', '', 'Admin')
        ON CONFLICT (uid) DO UPDATE SET
          source = 'core',
          profile = 'user',
          admin = true,
          account_expires = NULL
        WHERE users.status = 'active'
        RETURNING id, (xmax = 0) AS inserted
      `;
          if (created?.inserted)
            await coreUserEventPublisher().publish(tx, "user.created", {
              subject: created.id,
              data: { userId: created.id, provider: "local" },
            });
          return !!created && previous?.source === "freeipa";
        });
        if (convertedDirectoryAccount) log.warn("Emergency recovery converted a FreeIPA account to Core", { uid: EMERGENCY_ADMIN_UID });

        const user = await accounts.users.get({ uid: EMERGENCY_ADMIN_UID });
        if (!user) return jsonError(c, "Failed to resolve admin user.", 500);

        const sessionToken = await auth.session.create(c, user.id, {
          method: "admin_token",
          notify: notificationSender.sendNewBrowserSignIn,
        });
        log.info("Admin login successful");
        return c.json({ session_token: sessionToken, user });
      },
    );
