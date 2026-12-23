import { i18n } from "@k2b/stdlib";

/** The attachments page's own words. */
export const attachmentsPageMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      /** The head field's placeholder: short, so it is never cut; its name stays "Search attachments". */
      search: "Search files or notes",
      all: "All",
      images: "Images",
      sheets: "Spreadsheets",
      noMatches: "No attachments of this kind.",
      showAll: "Show all",
      unlinked: "No linked note",
    },
    de: {
      search: "Datei oder Notiz suchen",
      all: "Alle",
      images: "Bilder",
      sheets: "Tabellen",
      noMatches: "Keine Anhänge dieser Art.",
      showAll: "Alle zeigen",
      unlinked: "Keine verknüpfte Notiz",
    },
  },
});
