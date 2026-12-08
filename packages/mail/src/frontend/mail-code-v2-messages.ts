import { i18n } from "@k2b/stdlib";

/** Mail's words in the mailbox's Code page on UI v2: its own tabs and menu entry. The steps keep their own catalogs. */
export const mailCodeV2Messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: ({ name }: { name: string }) => `Code of ${name}`,
      place: ({ name }: { name: string }) => `Mailbox ${name}`,
      catchUpMenu: "Process existing mail …",
      tabCatchUp: "Process existing mail",
      tabHistory: "Retired rules",
      rulesLead: "The Mail rules from before the Code. They no longer run and stay here to read.",
      ruleColumn: "Rule",
      untilColumn: "Last ran",
      neverRan: "never",
      rulesMore: ({ count }: { count: number }) => `and ${count} more`,
      rulesNone: "This mailbox had no rules.",
      dayHint: "Days in UTC · read-only",
      day: "Day",
      accessFailed: "The access could not be changed.",
      needsManage: "Only who manages the mailbox changes its access.",
    },
    de: {
      title: ({ name }: { name: string }) => `Code von ${name}`,
      place: ({ name }: { name: string }) => `Postfach ${name}`,
      catchUpMenu: "Bestehende Mails verarbeiten …",
      tabCatchUp: "Bestehende Mails verarbeiten",
      tabHistory: "Frühere Regeln",
      rulesLead: "Die Mail-Regeln von vor dem Code. Sie laufen nicht mehr und stehen hier zum Nachlesen.",
      ruleColumn: "Regel",
      untilColumn: "Lief bis",
      neverRan: "nie",
      rulesMore: ({ count }: { count: number }) => `und ${count} weitere`,
      rulesNone: "Dieses Postfach hatte keine Regeln.",
      dayHint: "Tage in UTC · nur lesen",
      day: "Tag",
      accessFailed: "Der Zugriff ließ sich nicht ändern.",
      needsManage: "Den Zugriff ändert, wer das Postfach verwaltet.",
    },
  },
});
