import { i18n } from "@k2b/stdlib";

const words = /* @__PURE__ */ i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      columns: "Columns",
      unsaved: "Column changes not saved.",
      always: "Always",
      space: "When space allows",
      narrow: "When space is tight",
      restore: "Restore defaults",
      done: "Done",
      sorted: ({ name }: { name: string }) => `Sorted by ${name}`,
      reveal: ({ name }: { name: string }) => `Show sorted column ${name}`,
    },
    de: {
      columns: "Spalten",
      unsaved: "Spaltenänderungen nicht gespeichert.",
      always: "Immer",
      space: "Bei Platz",
      narrow: "Bei wenig Platz",
      restore: "Standard wiederherstellen",
      done: "Fertig",
      sorted: ({ name }) => `Sortiert nach ${name}`,
      reveal: ({ name }) => `Sortierte Spalte ${name} einblenden`,
    },
  },
});

export const layoutWords = (locale: string) => words.resolve([locale]).t;
