import { i18n } from "@k2b/stdlib";

/** Mail's words in the mailbox's Code page on UI v2: its own tabs and menu entry. The steps keep their own catalogs. */
export const mailCodeV2Messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: ({ name }: { name: string }) => `Code of ${name}`,
      menuTitle: ({ name }: { name: string }) => `Mailbox ${name}`,
      catchUpMenu: "Process existing mail …",
      tabCatchUp: "Process existing mail",
      tabHistory: "Retired rules",
      dayHint: "Days in UTC · read-only",
      day: "Day",
    },
    de: {
      title: ({ name }: { name: string }) => `Code von ${name}`,
      menuTitle: ({ name }: { name: string }) => `Postfach ${name}`,
      catchUpMenu: "Bestehende Mails verarbeiten …",
      tabCatchUp: "Bestehende Mails verarbeiten",
      tabHistory: "Frühere Regeln",
      dayHint: "Tage in UTC · nur lesen",
      day: "Tag",
    },
  },
});
