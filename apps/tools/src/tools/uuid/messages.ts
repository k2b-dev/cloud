import { i18n } from "@k2b/stdlib";

export const uuidMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      count: "Count",
      countDescription: "Number of UUIDs to generate at once",
      copyAll: "Copy all",
      regenerate: "Generate again",
      unavailable: "This browser makes UUIDs only on a page that is opened with https or on this computer.",
    },
    de: {
      count: "Anzahl",
      countDescription: "UUIDs pro Durchlauf",
      copyAll: "Alle kopieren",
      regenerate: "Neu erzeugen",
      unavailable: "Dieser Browser erzeugt UUIDs nur auf einer Seite, die mit https oder auf diesem Rechner geöffnet ist.",
    },
  },
});
