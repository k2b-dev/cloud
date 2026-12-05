import { i18n } from "@k2b/stdlib";

/** A count as the sentence needs it: the number for its grammar, and its text in the page's language. */
type Count = { count: number; text: string };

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
      isBaseFailed: "The file is not a Grids base.",
      readable: ({ tables, records }: { tables?: Count; records: Count }) => {
        if (tables?.count === 0) return "The file has no tables.";
        const where = tables === undefined ? "" : tables.count === 1 ? " in 1 table" : ` in ${tables.text} tables`;
        if (records.count === 0) return `The file has no records${where}.`;
        if (records.count === 1) return `1 record${where} can be read.`;
        return tables === undefined
          ? `All ${records.text} records and references can be read.`
          : `${records.text} records${where} can be read.`;
      },
      readableAll: "All records and references can be read.",
      readableFailed: "Grids could not read every record.",
      sums: "All sums and formulas are correct.",
      sumsFailed: "Not every sum and formula is correct.",
      search: ({ done, total }: { done: string; total: string }) => `Grids builds the search (${done} of ${total}).`,
      searchBuilding: "Grids builds the search.",
      searchDone: "The search is built.",
      searchFailed: "Grids could not build the search.",
      upload: ({ sent, total }: { sent: string; total: string }) => `Grids uploads the file (${sent} of ${total}).`,
      uploaded: "The file is uploaded.",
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
      notABase: "Grids cannot read the file as a base.",
      gone: "Grids no longer keeps the uploaded file.",
      tooLarge: "The file is larger than a base may be.",
      sumMismatchReason: "A sum in the file does not match its list.",
      incomplete: "The uploaded file is incomplete. Choose it again.",
      denied: "You may not run this import.",
      unavailable: "Grids could not reach its storage. Try again.",
      interrupted: "The import was interrupted. Grids resumes it where it stopped.",
      rebuild: "Grids could not finish building the base from the file.",
      busy: "Two transfers of yours are running already. Try again once one is done.",
      importFailed: "The import could not be finished.",
      connection: "The connection dropped. Grids continues where the upload stopped.",
      refile: ({ file }: { file: string }) => `Choose “${file}” again, so Grids continues the upload.`,
      wrongFile: ({ file }: { file: string }) => `This is not “${file}”. Choose that file.`,
      retry: "Try again",
      chooseFile: "Choose file",
      renameFailed: "Grids could not change the name. Try again.",
      cancelFailed: "Grids could not stop the import. Try again.",
      retryFailed: "Grids could not start the import again. Try again.",
      nameMissing: "The base needs a name.",
      copyOf: ({ name }: { name: string }) => `${name} (copy)`,
      importedBase: "Imported base",
      fromFile: "From a file",
      fromFileMeta: "An exported base (.sqlite)",
      fromFileShort: "Exported base",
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
      isBaseFailed: "Die Datei ist keine Grids-Base.",
      readable: ({ tables, records }: { tables?: Count; records: Count }) => {
        if (tables?.count === 0) return "Die Datei hat keine Tabellen.";
        const where = tables === undefined ? "" : tables.count === 1 ? " in 1 Tabelle" : ` in ${tables.text} Tabellen`;
        if (records.count === 0) return `Die Datei hat keine Datensätze${where}.`;
        if (records.count === 1) return `1 Datensatz${where} ist lesbar.`;
        return tables === undefined
          ? `Alle ${records.text} Datensätze und Verweise sind lesbar.`
          : `${records.text} Datensätze${where} sind lesbar.`;
      },
      readableAll: "Alle Datensätze und Verweise sind lesbar.",
      readableFailed: "Grids konnte nicht alle Datensätze lesen.",
      sums: "Alle Summen und Formeln stimmen.",
      sumsFailed: "Nicht alle Summen und Formeln stimmen.",
      search: ({ done, total }: { done: string; total: string }) => `Grids baut die Suche auf (${done} von ${total}).`,
      searchBuilding: "Grids baut die Suche auf.",
      searchDone: "Die Suche ist aufgebaut.",
      searchFailed: "Grids konnte die Suche nicht aufbauen.",
      upload: ({ sent, total }: { sent: string; total: string }) => `Grids lädt die Datei hoch (${sent} von ${total}).`,
      uploaded: "Die Datei ist hochgeladen.",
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
      notABase: "Grids kann die Datei nicht als Base lesen.",
      gone: "Grids hat die hochgeladene Datei nicht mehr.",
      tooLarge: "Die Datei ist größer, als eine Base sein darf.",
      sumMismatchReason: "Eine Summe in der Datei passt nicht zu ihrer Liste.",
      incomplete: "Die hochgeladene Datei ist unvollständig. Wähle sie noch einmal.",
      denied: "Du darfst diesen Import nicht ausführen.",
      unavailable: "Grids hat seinen Speicher nicht erreicht. Versuche es noch einmal.",
      interrupted: "Der Import wurde unterbrochen. Grids setzt ihn an derselben Stelle fort.",
      rebuild: "Grids konnte die Base aus der Datei nicht fertig aufbauen.",
      busy: "Es laufen schon zwei deiner Übertragungen. Versuche es, wenn eine fertig ist.",
      importFailed: "Der Import ließ sich nicht abschließen.",
      connection: "Die Verbindung brach ab. Grids lädt weiter, wo es stand.",
      refile: ({ file }: { file: string }) => `Wähle „${file}“ noch einmal, damit Grids weiter hochlädt.`,
      wrongFile: ({ file }: { file: string }) => `Das ist nicht „${file}“. Wähle diese Datei.`,
      retry: "Erneut versuchen",
      chooseFile: "Datei wählen",
      renameFailed: "Grids konnte den Namen nicht ändern. Versuche es noch einmal.",
      cancelFailed: "Grids konnte den Import nicht abbrechen. Versuche es noch einmal.",
      retryFailed: "Grids konnte den Import nicht neu starten. Versuche es noch einmal.",
      nameMissing: "Die Base braucht einen Namen.",
      copyOf: ({ name }: { name: string }) => `${name} (Kopie)`,
      importedBase: "Importierte Base",
      fromFile: "Aus einer Datei",
      fromFileMeta: "Eine exportierte Base (.sqlite)",
      fromFileShort: "Exportierte Base",
    },
  },
});
