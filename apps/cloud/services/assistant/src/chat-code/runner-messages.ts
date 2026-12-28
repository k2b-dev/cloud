import { i18n } from "@k2b/stdlib";

/** What the turn host says about a script. Only the server needs it, so it stays out of the messages for the browser. */
export const runnerMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      memoryLimit:
        "The script needed more memory than a run has (128 MiB by default). Keep less data at once, for example pass on rows one by one.",
    },
    de: {
      memoryLimit:
        "Das Skript brauchte mehr Speicher, als ein Lauf hat (standardmäßig 128 MiB). Halte weniger Daten gleichzeitig, gib zum Beispiel Zeilen einzeln weiter.",
    },
  },
});
