import { i18n } from "@k2b/stdlib";

// The links and the sentence below every email. The preview of an email template shows the same words.
const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      imprint: "Imprint",
      terms: "Terms",
      privacy: "Privacy",
      automatic: "This message was sent automatically. Please do not reply to this email.",
    },
    de: {
      imprint: "Impressum",
      terms: "Nutzungsbedingungen",
      privacy: "Datenschutz",
      automatic: "Diese Nachricht wurde automatisch verschickt. Bitte antworte nicht auf diese E-Mail.",
    },
  },
});

export const emailFooterWords = (locale: string) => messages.resolve([locale]).t;
