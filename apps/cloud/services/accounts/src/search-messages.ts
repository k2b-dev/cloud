import { i18n } from "@k2b/stdlib";
export const accountsSearchMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: "Accounts",
      description: "Find users, groups and service accounts you can open.",
      groups: "Find groups you can open.",
      needsPerson: "The search in Accounts needs a person. Sign in as a person, or use an API key with all rights of a person.",
      unavailable: "Account search requires a full user account.",
    },
    de: {
      title: "Zugänge",
      description: "Nutzer, Gruppen und Dienstkonten finden, die du öffnen kannst.",
      groups: "Gruppen finden, die du öffnen kannst.",
      needsPerson:
        "Die Suche in Zugänge braucht eine Person. Melde dich als Person an oder benutze einen API-Schlüssel mit allen Rechten einer Person.",
      unavailable: "Die Suche unter Zugänge benötigt ein vollwertiges Benutzerkonto.",
    },
  },
});
