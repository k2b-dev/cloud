import { createHash } from "node:crypto";
import { accountSource, notifications, settings } from "@k2b/cloud/services";
import { createAuthLoginUrl } from "@k2b/cloud/shared";
import { app } from "../../config";
import { cloudUrl } from "../../notifications";
import { requestDirectory } from "./directory";
import type { RequestDeps } from "./index";

const fingerprint = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 32);

/** Core's expiry for a new FreeIPA account, as for every account Core created in FreeIPA so far. */
const expiry = async (): Promise<Date | null> => {
  const days = await settings.get<number | null>("user.account.ipa_expires_days");
  if (!days || days <= 0) return null;
  const at = new Date();
  at.setDate(at.getDate() + days);
  return at;
};

/** Delivered, or queued for delivery: the notification service took the mail, as Core's own senders count it. */
const accepted = (result: { status: string }) => result.status === "delivered" || result.status === "queued";

/** The application's own connections: Core's account source, FreeIPA, and the notification service. */
export const requestDeps: RequestDeps = {
  source: accountSource,
  directory: requestDirectory,
  accepting: async () => (await app.settings.get("freeipa.account_requests")) === true,
  expiry,
  mail: {
    confirm: async (email, token, locale) => {
      const link = `${await cloudUrl()}/share/freeipa/request/confirm?${new URLSearchParams({ token })}`;
      return accepted(
        await notifications.send(app.notifications.requestConfirm, {
          recipient: { email },
          data: { link },
          idempotencyKey: `request-confirm:${fingerprint(token)}`,
          locale,
        }),
      );
    },
    signIn: async (email, locale) => {
      return accepted(
        await notifications.send(app.notifications.requestSignIn, {
          recipient: { email },
          // the sign-in returns to the request page with a fresh sign-in, which a request of a signed-in person needs
          data: { link: createAuthLoginUrl(await cloudUrl(), { redirectTo: "/share/freeipa/request?reauthenticate=1" }) },
          idempotencyKey: `request-sign-in:${crypto.randomUUID()}`,
          locale,
        }),
      );
    },
    denied: async (request, email, reason, locale) => {
      return accepted(
        await notifications.send(app.notifications.requestDenied, {
          recipient: { email },
          data: { reason },
          idempotencyKey: `request-denied:${request}`,
          locale,
        }),
      );
    },
    welcome: async (key, email, entry, locale) => {
      return accepted(
        await notifications.send(app.notifications.welcome, {
          recipient: { email },
          data: { uid: entry.handle, temporaryPassword: entry.password, accountExpires: entry.expiresAt?.toISOString() ?? null },
          idempotencyKey: `request-welcome:${key}`,
          locale,
        }),
      );
    },
  },
};
