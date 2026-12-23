import { i18n } from "@k2b/stdlib";
import type { Context } from "hono";
import { getLocale } from "../../server/locale";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      recovery: "Use another sign-in method to confirm your identity. To recover an account, sign out first.",
      mismatch: "Sign in with the account already open in this browser. If your session expired, open the sign-in page and start again.",
    },
    de: {
      recovery: "Die Identität mit einer anderen Anmeldemethode bestätigen. Zur Kontowiederherstellung zuerst abmelden.",
      mismatch: "Mit dem in diesem Browser geöffneten Konto anmelden. Bei abgelaufener Sitzung die Anmeldeseite öffnen und neu beginnen.",
    },
  },
});

export const accountMismatchResponse = (c: Context) =>
  c.json({ code: "ACCOUNT_MISMATCH", message: messages.resolve([getLocale(c)]).t.mismatch }, 403);

export const confirmationRecoveryResponse = (c: Context) =>
  c.json({ code: "CONFIRMATION_METHOD_UNAVAILABLE", message: messages.resolve([getLocale(c)]).t.recovery }, 403);
