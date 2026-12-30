import type { AccountActivity } from "@k2b/cloud/contracts";
import type { HistoryActorNames } from "@k2b/cloud/shared";
import { ACCOUNT_KINDS } from "./kinds";
import type { AccountMessages } from "./messages";

/** The app's own words for each self-service action of the audit log; a guard test keeps it complete. */
export const activityWords = (t: AccountMessages): Record<string, string> => ({
  "accounts.user.change_own_password": t.activityPasswordChanged,
  "accounts.user.remove_self": t.activityAccountDeleted,
  "accounts.user.update": t.activityProfileUpdated,
  "accounts.request.create": t.activityRequestSubmitted,
  "accounts.request.withdraw": t.activityRequestWithdrawn,
  "accounts.user.extend_account": t.activityAccountExtended,
  "service_account.create": t.activityServiceAccountCreated,
  "service_account.update": t.activityServiceAccountUpdated,
  "service_account.avatar.update": t.activityServiceAccountPicture,
  "service_account.avatar.clear": t.activityServiceAccountPicture,
  "service_account.delete": t.activityServiceAccountDeleted,
  "service_account_credential.create": t.activityApiKeyCreated,
  "service_account_credential.replace": t.activityApiKeyReplaced,
  "service_account_credential.revoke": t.activityApiKeyRevoked,
  "service_account_credential.authenticate": t.activityApiKeyUsed,
  "webauthn_credential.create": t.activityPasskeyAdded,
  "webauthn_credential.delete": t.activityPasskeyRemoved,
  "webauthn_credential.authenticate": t.activityPasskeyUsed,
  "auth.pwa.device.enroll": t.activityAppPaired,
  "auth.pwa.device.revoke": t.activityAppRemoved,
  "auth.session.sign_out_others": t.activitySignedOutElsewhere,
});

/** Whether the attempt was refused or failed: then its outcome stands beside it as a chip. */
const activityRefused = (entry: Pick<AccountActivity, "outcome">): boolean => entry.outcome !== "allowed";

/**
 * The app's own words for an activity it knows; the audit label for any other. A sign-in that did not go through is
 * named neutrally ("Anmeldung mit Passkey"): the outcome chip beside it says refused or failed, once.
 */
export const activityLabel = (entry: AccountActivity, t: AccountMessages): string => {
  if (activityRefused(entry) && entry.action === "webauthn_credential.authenticate") return t.activityPasskeySignIn;
  if (activityRefused(entry) && entry.action === "service_account_credential.authenticate") return t.activityApiKeySignIn;
  return activityWords(t)[entry.action] ?? entry.label;
};

/** The outcome of an attempt that did not go through, as a chip's word and state; nothing for one that did. */
export const activityOutcome = (
  entry: Pick<AccountActivity, "outcome">,
  t: AccountMessages,
): { label: string; tone: "warn" | "bad" } | null =>
  entry.outcome === "denied"
    ? { label: t.outcomeDenied, tone: "warn" }
    : entry.outcome === "failed"
      ? { label: t.outcomeFailed, tone: "bad" }
      : null;

/** An account event as the kind of thing it touched, with the same mark as on the account's pages. */
const activityMark = (action: string) =>
  action.startsWith("webauthn_credential.")
    ? ACCOUNT_KINDS.passkey
    : action.startsWith("service_account_credential.")
      ? ACCOUNT_KINDS.apiKey
      : action.startsWith("service_account.")
        ? ACCOUNT_KINDS.serviceAccount
        : action.startsWith("auth.pwa.device.")
          ? ACCOUNT_KINDS.phone
          : action === "accounts.user.change_own_password"
            ? ACCOUNT_KINDS.password
            : action === "auth.session.sign_out_others"
              ? ACCOUNT_KINDS.session
              : action === "accounts.user.remove_self"
                ? ACCOUNT_KINDS.deletion
                : action.startsWith("accounts.request.")
                  ? ACCOUNT_KINDS.freeIpa
                  : ACCOUNT_KINDS.profile;

/** The server formats the time and words once for both the security preview and the activity page. */
export type ActivityRow = {
  id: string;
  at: string;
  time: string;
  title: string;
  icon: string;
  color?: string;
  source: string;
  href?: string | null;
  detail?: string | null;
  outcome: { label: string; tone?: "ok" | "warn" | "bad" } | null;
  /** Who acted, when it was not the person alone but a service account, such as an API key of theirs. */
  via?: HistoryActorNames;
};

export const accountEvent = (entry: AccountActivity, t: AccountMessages): Omit<ActivityRow, "time"> => ({
  id: String(entry.id),
  at: entry.createdAt,
  title: activityLabel(entry, t),
  ...activityMark(entry.action),
  source: entry.context || t.accountContext,
  outcome: activityOutcome(entry, t),
});
