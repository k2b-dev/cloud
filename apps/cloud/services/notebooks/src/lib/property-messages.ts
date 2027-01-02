import { i18n } from "@k2b/stdlib";

/** The kinds of a property by name, for the page, the server and the command line. */
export const propertyMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      text: "Text",
      number: "Number",
      euro: "Euro",
      percent: "Percent",
      date: "Date",
      checkbox: "Yes/no",
    },
    de: {
      text: "Text",
      number: "Zahl",
      euro: "Euro",
      percent: "Prozent",
      date: "Datum",
      checkbox: "Ja/Nein",
    },
  },
});
