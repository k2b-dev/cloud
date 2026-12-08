import { accountCategory } from "../../contracts/account-categories";
import type { User } from "../../contracts/shared";
import { redis, sql } from "../../runtime/clients";
import { createAuthLoginUrl } from "../../shared/redirect";
import { isAccountAllowed, isAccountCategoryAllowed } from "../account-category-policy";
import { accounts } from "../accounts";
import { hasReservedEmergencyUid, reservedEmergencyIdentitySql } from "../accounts/identity";
import { logger } from "../logging";
import { providers } from "../providers";
import * as settings from "../settings";
import * as deferred from "./deferred";
import type { AuthNotificationSender } from "./notification-sender";

const log = logger("auth:magic-link");
const IPA_HINT_COOLDOWN_SECONDS = 300;

const normalizeEmail = (email: string): string => email.trim().toLowerCase();
const ipaHintCooldownKey = (email: string): string => `ipa-email-login-hint-cooldown:${email}`;

const getAppUrl = async (): Promise<string> => {
  const rawAppUrl = await settings.get<string>("app.url");
  return rawAppUrl.startsWith("http") ? rawAppUrl : `https://${rawAppUrl}`;
};

const hasIpaAccountForEmail = async (email: string): Promise<boolean> => {
  const rows = await sql<{ exists: boolean }[]>`
    SELECT EXISTS (
      SELECT 1
      FROM auth.users
      WHERE provider = 'ipa'
        AND lower(btrim(mail)) = ${email}
    ) AS exists
  `;
  return Boolean(rows[0]?.exists);
};

const claimIpaHintCooldown = async (email: string): Promise<boolean> => {
  const result = await redis.send("SET", [ipaHintCooldownKey(email), "1", "EX", String(IPA_HINT_COOLDOWN_SECONDS), "NX"]);
  return result === "OK";
};

const sendIpaEmailLoginHint = async (
  params: { email: string; redirectTo?: string; locale?: string },
  notificationSender: AuthNotificationSender,
): Promise<void> => {
  const appUrl = await getAppUrl();
  const loginUrl = createAuthLoginUrl(appUrl, {
    method: "ipa",
    redirectTo: params.redirectTo,
  });
  const result = await notificationSender.sendIpaLoginHint({ email: params.email, loginUrl, locale: params.locale });
  if (result.status === "error") log.error("FreeIPA login hint delivery failed", { notificationId: result.id });
};

// A username resolves to the stored email of exactly one account; anything
// else (unknown, ambiguous casing, no email) behaves like an unknown email.
const resolveEmailForUsername = async (username: string): Promise<string | null> => {
  const rows = await sql<{ mail: string | null }[]>`
    SELECT mail FROM auth.users WHERE lower(uid) = lower(${username}) LIMIT 2
  `;
  const mail = rows.length === 1 ? rows[0]?.mail : null;
  return mail ? normalizeEmail(mail) : null;
};

type SignInLinkRequest = { email: string; redirectTo?: string; locale?: string; category?: "guest" | "login" };

/**
 * Accepts a sign-in link request without revealing whether an account exists.
 * The lookup and delivery run after this returns, so existing, unknown and
 * mail-less accounts get the same response in the same time. `settled`
 * resolves when that bounded background work has finished or was dropped
 * under overload; it never rejects.
 */
export const request = (params: SignInLinkRequest, notificationSender: AuthNotificationSender): { ok: true; settled: Promise<void> } => ({
  ok: true,
  settled: deferred.run("Sign-in link request", () => deliverSignInLink(params, notificationSender)),
});

const deliverSignInLink = async (params: SignInLinkRequest, notificationSender: AuthNotificationSender): Promise<void> => {
  const identifier = params.email.trim();
  const email = identifier.includes("@") ? normalizeEmail(identifier) : await resolveEmailForUsername(identifier);
  if (!email) return;
  const hasIpaUser = await hasIpaAccountForEmail(email);
  const userRows = hasIpaUser
    ? []
    : await sql<
        { uid: string; provider: "local" | "ipa"; profile: "guest" | "user" }[]
      >`SELECT uid, provider, profile FROM auth.users WHERE lower(btrim(mail)) = ${email}`;
  const localUser = userRows.find((row) => row.provider === "local");
  if (localUser && hasReservedEmergencyUid(localUser)) return;
  const allowSelfRegistration = await settings.get<boolean>("user.allow_self_registration");

  if (hasIpaUser) {
    if (!(await isAccountCategoryAllowed({ provider: "ipa", profile: "user" }))) return;
    if (await claimIpaHintCooldown(email)) {
      await sendIpaEmailLoginHint({ email, redirectTo: params.redirectTo, locale: params.locale }, notificationSender).catch((error) => {
        log.warn("Failed to send FreeIPA email-login hint", {
          email,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
    return;
  }

  if (localUser && ((params.category && accountCategory(localUser) !== params.category) || !(await isAccountCategoryAllowed(localUser))))
    return;
  if (
    !localUser &&
    (!allowSelfRegistration || params.category === "login" || !(await isAccountCategoryAllowed({ provider: "local", profile: "guest" })))
  ) {
    return;
  }

  const token = await providers.local.auth.createMagicLinkToken({ email, category: params.category, ttlSeconds: 300 });
  const appUrl = await getAppUrl();
  const magicLink = createAuthLoginUrl(appUrl, { token, redirectTo: params.redirectTo });

  try {
    const result = await notificationSender.sendMagicLink({ email, token, magicLink, locale: params.locale });
    if (result.status === "error") log.error("Magic link delivery failed", { notificationId: result.id });
  } catch (error) {
    // The durable sender records accepted delivery failures; pre-persistence failures land here.
    log.error("Magic link notification could not be accepted", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
};

type VerifyResult =
  | { ok: true; userId: string; user: User; email: string | null; createdGuest: boolean }
  | { ok: false; status: 401; message: string }
  | { ok: false; status: number; message: string };

const unknownEmailAccount = {
  ok: false,
  status: 401,
  message: "Only existing local accounts can sign in with email. Contact an administrator if you need access.",
} as const;

const signIn = async (params: {
  userId: string;
  email?: string;
  createdGuest?: boolean;
  category?: "guest" | "login";
}): Promise<VerifyResult> => {
  const user = await accounts.users.get({ id: params.userId });
  if (!user) {
    return { ok: false, status: 401, message: "User not found" };
  }
  if (hasReservedEmergencyUid(user))
    return params.email ? unknownEmailAccount : { ok: false, status: 401, message: "Invalid or expired token" };
  if (!(await isAccountAllowed(user)) || (params.category && accountCategory(user) !== params.category))
    return { ok: false, status: 403, message: "This account cannot sign in through this category. Contact an administrator." };
  return { ok: true, userId: params.userId, user, email: params.email ?? user.mail, createdGuest: params.createdGuest ?? false };
};

/** Administrator-issued tokens name the account itself, so they work without an email address. */
const verifyAccountToken = async (userId: string): Promise<VerifyResult> => {
  const [row] = await sql<{ expired: boolean }[]>`
    SELECT account_expires IS NOT NULL AND account_expires <= now() AS expired
    FROM auth.users
    WHERE id = ${userId}::uuid AND provider = 'local' AND NOT ${reservedEmergencyIdentitySql("users")}
  `;
  if (!row) return { ok: false, status: 401, message: "Invalid or expired token" };
  if (row.expired) return { ok: false, status: 403, message: "Your account has expired. Contact an administrator." };
  return signIn({ userId });
};

export const verify = async (params: { token: string }): Promise<VerifyResult> => {
  const payload = await providers.local.auth.consumeMagicLinkToken(params.token);
  if (!payload) {
    return { ok: false, status: 401, message: "Invalid or expired token" };
  }
  if ("userId" in payload) return verifyAccountToken(payload.userId);

  const { email, category } = payload;
  const normalizedEmail = normalizeEmail(email);
  if (await hasIpaAccountForEmail(normalizedEmail)) {
    return {
      ok: false,
      status: 401,
      message: "This email address belongs to a FreeIPA-managed account. Sign in with FreeIPA.",
    };
  }

  // Resolve the identity before applying expiry or self-registration policy.
  // The reserved account follows the unknown-account response even with a legacy date.
  const [localUser] = await sql<{ id: string; uid: string; provider: "local"; expired: boolean }[]>`
    SELECT id, uid, provider, account_expires IS NOT NULL AND account_expires <= now() AS expired
    FROM auth.users
    WHERE lower(btrim(mail)) = ${normalizedEmail} AND provider = 'local'
    ORDER BY (account_expires IS NULL OR account_expires > now()) DESC, profile = 'user' DESC
    LIMIT 1
  `;

  if (localUser && hasReservedEmergencyUid(localUser)) return unknownEmailAccount;
  if (localUser?.expired) return { ok: false, status: 403, message: "Your account has expired. Contact an administrator." };

  let userId: string;
  let createdGuest = false;
  if (localUser) {
    userId = localUser.id;
  } else {
    const allowSelfRegistration = await settings.get<boolean>("user.allow_self_registration");
    if (!allowSelfRegistration || category === "login" || !(await isAccountCategoryAllowed({ provider: "local", profile: "guest" }))) {
      return unknownEmailAccount;
    }
    const guest = await providers.local.users.createGuest({ email });
    if (!guest.ok) {
      return { ok: false, status: guest.status, message: guest.error };
    }
    userId = guest.data.id;
    createdGuest = true;
  }

  return signIn({ userId, email, createdGuest, category });
};
