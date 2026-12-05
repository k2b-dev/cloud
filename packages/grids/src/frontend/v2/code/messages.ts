import { i18n } from "@k2b/stdlib";

type Base = { base: string };
type Account = { account: string; base: string };

/** The words of a base's Code in Grids v2: its sidebar entries and its page (mockup cloud-dev/code-ueberall v4, Grids). */
export const codeMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      automations: "Automations",
      /** A Code page whose root route has no title of its own. */
      homePage: "Home page",
      emptyText:
        "With Code the base gets its own pages, automations when something changes and webhooks for other services. Gustav writes it, you switch it on.",
      suggestion1: "Create an e-invoice and a PDF when an invoice is finalised",
      suggestion2: "Match new payments with open invoices every morning",
      suggestion3: "Show a page with all orders that are due this week",
      noGrant: ({ account, base }: Account) =>
        `“${account}” has no access to the base ${base}. Without Edit it cannot read or change records.`,
      giveAccess: "Give access",
      accessFailed: "The access could not be changed.",
      needsManage: "Only who manages the base changes its access.",
      codeOf: ({ base }: Base) => `Code of ${base}`,
    },
    de: {
      automations: "Automationen",
      homePage: "Startseite",
      emptyText:
        "Mit Code bekommt die Base eigene Seiten, Automationen bei Änderungen und Webhooks für andere Dienste. Gustav schreibt ihn, du schaltest ihn ein.",
      suggestion1: "Erzeuge beim Finalisieren einer Rechnung E-Rechnung und PDF",
      suggestion2: "Gleiche jeden Morgen neue Zahlungen mit offenen Rechnungen ab",
      suggestion3: "Zeig eine Seite mit allen Aufträgen, die diese Woche fertig werden",
      noGrant: ({ account, base }) =>
        `„${account}“ hat keinen Zugriff auf die Base ${base}. Ohne Bearbeiten kann er keine Datensätze lesen oder ändern.`,
      giveAccess: "Zugriff geben",
      accessFailed: "Der Zugriff ließ sich nicht ändern.",
      needsManage: "Den Zugriff ändert, wer die Base verwaltet.",
      codeOf: ({ base }) => `Code von ${base}`,
    },
  },
});
