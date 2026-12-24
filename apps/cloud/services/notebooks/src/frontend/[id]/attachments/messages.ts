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
      noKind: "There are no attachments of this kind. You can {action}.",
      showAll: "show all attachments",
      unlinked: "No linked note",
    },
    de: {
      search: "Datei oder Notiz suchen",
      all: "Alle",
      images: "Bilder",
      sheets: "Tabellen",
      noKind: "Es gibt keine Anhänge dieser Art. Du kannst dir {action}.",
      showAll: "alle Anhänge ansehen",
      unlinked: "Keine verknüpfte Notiz",
    },
  },
});
