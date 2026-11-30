import { i18n } from "@k2b/stdlib";

/** Words of exporting a base to a file and of a new base from a file (mockup `cloud-dev/grids-v2-neu` v19, part 7). */
export const transferMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      exportTitle: ({ name }: { name: string }) => `Export ${name}`,
      exportHolds: ({ tables }: { tables: number }) =>
        `The file holds ${tables === 1 ? "the table" : `all ${tables} tables`} with schema, history, views and number sequences. Rights and files are not in it.`,
      withFiles: ({ size }: { size: string }) => `Add the files as a ZIP (${size})`,
      cancel: "Cancel",
      download: "Download",
      importTitle: "New base from a file",
      importFailedTitle: "Import stopped",
      name: "Name",
      checks: "Checks of the file",
      isBase: "The file is a Grids base.",
      readable: ({ records }: { records: string }) => `All ${records} records and references can be read.`,
      sums: "All sums and formulas are correct.",
      search: ({ done, total }: { done: string; total: string }) => `Grids builds the search (${done} of ${total}).`,
      sumMismatch: ({ record, field, list }: { record: string; field: string; list: string }) =>
        `In ${record}, “${field}” does not match “${list}”.`,
      foreignTriggers: "The file carries rules that Grids did not write.",
      checkDone: "done",
      checkRunning: "running",
      checkFailed: "failed",
      youManage: "You manage the new base.",
      changedOutside: "Someone changed the file outside of Grids.",
      nothingCreated: "Grids created nothing.",
      openBase: "Open base",
      otherFile: "Other file",
      close: "Close",
    },
    de: {
      exportTitle: ({ name }: { name: string }) => `${name} exportieren`,
      exportHolds: ({ tables }: { tables: number }) =>
        `Die Datei enthält ${tables === 1 ? "die Tabelle" : `alle ${tables} Tabellen`} mit Schema, Protokoll, Ansichten und Nummernkreisen. Rechte und Dateien sind nicht dabei.`,
      withFiles: ({ size }: { size: string }) => `Dateien als ZIP dazulegen (${size})`,
      cancel: "Abbrechen",
      download: "Herunterladen",
      importTitle: "Neue Base aus einer Datei",
      importFailedTitle: "Import abgebrochen",
      name: "Name",
      checks: "Prüfungen der Datei",
      isBase: "Die Datei ist eine Grids-Base.",
      readable: ({ records }: { records: string }) => `Alle ${records} Datensätze und Verweise sind lesbar.`,
      sums: "Alle Summen und Formeln stimmen.",
      search: ({ done, total }: { done: string; total: string }) => `Grids baut die Suche auf (${done} von ${total}).`,
      sumMismatch: ({ record, field, list }: { record: string; field: string; list: string }) =>
        `In ${record} passt „${field}“ nicht zu „${list}“.`,
      foreignTriggers: "Die Datei bringt Regeln mit, die Grids nicht geschrieben hat.",
      checkDone: "erledigt",
      checkRunning: "läuft",
      checkFailed: "fehlgeschlagen",
      youManage: "Du verwaltest die neue Base.",
      changedOutside: "Jemand hat die Datei außerhalb von Grids verändert.",
      nothingCreated: "Grids hat nichts angelegt.",
      openBase: "Base öffnen",
      otherFile: "Andere Datei",
      close: "Schließen",
    },
  },
});
