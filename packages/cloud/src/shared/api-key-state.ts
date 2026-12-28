// Whether an API key works, in words and with its mark. Free of JSX, so a page, an API and `cld` can use it.
import { i18n } from "@k2b/stdlib";
import type { ApiKeyState } from "../contracts/shared";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      active: "Active",
      revoked: "Revoked",
      expired: "Expired",
      account_disabled: "Account disabled",
      account_waiting: "Waiting for its app",
      owner_locked: "Person locked",
      owner_expired: "Person expired",
    },
    de: {
      active: "Aktiv",
      revoked: "Widerrufen",
      expired: "Abgelaufen",
      account_disabled: "Konto deaktiviert",
      account_waiting: "Wartet auf die App",
      owner_locked: "Person gesperrt",
      owner_expired: "Person abgelaufen",
    },
  },
});

/** What a mark at the key says and how it looks: a key that only waits or has run out is no fault. */
export const apiKeyStateMark = (
  state: ApiKeyState,
  locale: string | null | undefined,
): { label: string; status: "ok" | "warn" | "bad" } => ({
  label: messages.resolve([locale ?? "en"]).t[state],
  status: state === "active" ? "ok" : state === "expired" || state === "account_waiting" ? "warn" : "bad",
});

/** The column "state" of a list of keys in `cld`. It stays empty for a Cloud from before keys had a state. */
export const apiKeyStateCell = (state: ApiKeyState | undefined, locale: string | null | undefined): string =>
  state ? apiKeyStateMark(state, locale).label : "";
