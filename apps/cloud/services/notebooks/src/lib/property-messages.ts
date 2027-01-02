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
      person: "Person",
      tags: "Tags",
      link: "Link",
      created: "Created",
      updated: "Last changed",
      backlinks: "Linked from",
      links: "Links to",
      files: "Files",
      tasks: "Tasks",
      deletedAccount: "Deleted account",
    },
    de: {
      text: "Text",
      number: "Zahl",
      euro: "Euro",
      percent: "Prozent",
      date: "Datum",
      checkbox: "Ja/Nein",
      person: "Person",
      tags: "Tags",
      link: "Link",
      created: "Erstellt",
      updated: "Zuletzt geändert",
      backlinks: "Verlinkt von",
      links: "Verlinkt auf",
      files: "Dateien",
      tasks: "Aufgaben",
      deletedAccount: "Gelöschtes Konto",
    },
  },
});
