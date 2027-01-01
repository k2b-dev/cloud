import { i18n } from "@k2b/stdlib";

// The words of the account pages. The expiry reminder and the preview of its template show the same ones.
const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: { ipa: "FreeIPA account", "local-user": "Full account", "local-guest": "Guest account" },
    de: { ipa: "FreeIPA-Konto", "local-user": "Vollkonto", "local-guest": "Gastkonto" },
  },
});

export const accountKindWords = (locale: string) => messages.resolve([locale]).t;
