import { i18n } from "@k2b/stdlib";
import type { SqlProblem } from "./model";

type Place = { line?: number; column?: number };
const placeEn = (p: Place) => (p.line ? `Line ${p.line}${p.column ? `, character ${p.column}` : ""}: ` : "");
const placeDe = (p: Place) => (p.line ? `Zeile ${p.line}${p.column ? `, Zeichen ${p.column}` : ""}: ` : "");

const problemEn = (p: SqlProblem): string => {
  const name = p.name ?? "";
  switch (p.code) {
    case "empty":
      return "There is no query to run.";
    case "too_long":
      return "The query is longer than 16 KB.";
    case "read_only":
      return "The console only reads: a query starts with SELECT, WITH or VALUES.";
    case "one_statement":
      return "The console runs one query at a time.";
    case "internal":
      return p.name
        ? `“${name}” is not a table of the base. The console reads its tables, without trash and history.`
        : "The query reads something that is not a table of the base. The console reads its tables, without trash and history.";
    case "unknown_table":
      return `There is no table “${name}”.`;
    case "unknown_column":
      return `There is no column “${name}”.`;
    case "unknown_function":
      return `There is no function “${name}”.`;
    case "ambiguous_column":
      return `“${name}” is in several tables. Write the table before it, such as r.${name}.`;
    case "syntax":
      return p.name ? `The query cannot be read near “${name}”.` : "The query ends too early.";
    case "row_too_large":
      return "One row alone is larger than 1 MB. Select fewer or shorter columns.";
    case "timeout":
      return "The query took longer than 30 s. Narrow it down with WHERE or LIMIT.";
    case "too_complex":
      return "The query is too complex to check. Split it up or write it more simply.";
    default:
      return p.detail ? `SQLite says: ${p.detail}` : "The query did not run.";
  }
};
const problemDe = (p: SqlProblem): string => {
  const name = p.name ?? "";
  switch (p.code) {
    case "empty":
      return "Es gibt keine Abfrage zum Ausführen.";
    case "too_long":
      return "Die Abfrage ist länger als 16 KB.";
    case "read_only":
      return "Die Konsole liest nur: Eine Abfrage beginnt mit SELECT, WITH oder VALUES.";
    case "one_statement":
      return "Die Konsole führt eine Abfrage auf einmal aus.";
    case "internal":
      return p.name
        ? `„${name}“ ist keine Tabelle der Base. Die Konsole liest ihre Tabellen, ohne Papierkorb und Verlauf.`
        : "Die Abfrage liest etwas, das keine Tabelle der Base ist. Die Konsole liest ihre Tabellen, ohne Papierkorb und Verlauf.";
    case "unknown_table":
      return `Die Tabelle „${name}“ gibt es nicht.`;
    case "unknown_column":
      return `Die Spalte „${name}“ gibt es nicht.`;
    case "unknown_function":
      return `Die Funktion „${name}“ gibt es nicht.`;
    case "ambiguous_column":
      return `„${name}“ steht in mehreren Tabellen. Schreib die Tabelle davor, etwa r.${name}.`;
    case "syntax":
      return p.name ? `Die Abfrage ist bei „${name}“ nicht lesbar.` : "Die Abfrage endet zu früh.";
    case "row_too_large":
      return "Schon eine Zeile ist größer als 1 MB. Wähle weniger oder kürzere Spalten.";
    case "timeout":
      return "Die Abfrage brauchte länger als 30 s. Schränke sie mit WHERE oder LIMIT ein.";
    case "too_complex":
      return "Die Abfrage ist zu verschachtelt, um sie zu prüfen. Teile sie auf oder schreib sie einfacher.";
    default:
      return p.detail ? `SQLite meldet: ${p.detail}` : "Die Abfrage lief nicht.";
  }
};

const rowsEn = (n: number) => (n === 1 ? "1 row" : `${n.toLocaleString("en")} rows`);
const rowsDe = (n: number) => (n === 1 ? "1 Zeile" : `${n.toLocaleString("de")} Zeilen`);
const sizeOf = (bytes: number, locale: string) =>
  bytes >= 1_000_000
    ? `${(bytes / 1_048_576).toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`
    : `${(bytes / 1024).toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} KB`;

/** Words of a base's SQL console (mockup cloud-dev/grids-v2-gesamt v3, sql.html). */
export const sqlMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: "SQL console",
      yesterday: "yesterday",
      table: "Table",
      newQuery: "New query",
      changed: "changed",
      save: "Save",
      saveChange: "Save change",
      saveTitle: "Save query",
      name: "Name",
      cancel: "Cancel",
      run: "Run",
      stop: "Stop",
      askWith: ({ name }: { name: string }) => `Look at it with ${name}`,
      editor: "SQL query",
      readOnly: "Read only",
      resultTable: "Result",
      place: ({ line, column }: { line: number; column: number }) => `Line ${line}, character ${column}`,
      completions: ({ table }: { table: string | null }) => (table ? `Fields of ${table}` : "Tables and fields"),
      completionKeys: "↵ insert · Esc close",
      // result
      rows: rowsEn,
      // the words after the count of rows, which stands bold before them
      resultMeta: ({ rows, ms, bytes }: { rows: number; ms: number; bytes: number }) =>
        `${rows === 1 ? "row" : "rows"} · ${ms.toLocaleString("en")} ms · ${sizeOf(bytes, "en")}`,
      cutMeta: ({ rows, bytes, ms }: { rows: number; ms: number; bytes: number }) =>
        `${rows === 1 ? "row" : "rows"} · ${sizeOf(bytes, "en")} · ${ms.toLocaleString("en")} ms`,
      cents: "Money in cents",
      scaled: "Decimals as whole numbers",
      csv: "CSV",
      running: ({ seconds }: { seconds: string }) => `Running for ${seconds} s`,
      limits: "Limits: 30 s · 1 MB",
      notRun: ({ ms }: { ms: number }) => `Not run · ${ms.toLocaleString("en")} ms`,
      cutBytes: ({ rows }: { rows: number }) => `The result is cut at 1 MB. There are more than the ${rowsEn(rows)} here.`,
      cutTime: ({ rows }: { rows: number }) => `The result is cut after 30 s. There may be more than the ${rowsEn(rows)} here.`,
      cutHint: "Narrow the query down with WHERE or LIMIT. The CSV holds exactly these rows; the whole base comes with",
      exportBase: "Export",
      moreRows: ({ count, cut }: { count: number; cut: boolean }) =>
        `${count.toLocaleString("en")} more loaded rows${cut ? " · cut after them" : " · all in the CSV"}`,
      problem: (p: SqlProblem) => `${placeEn(p)}${problemEn(p)}`,
      didYouMean: "Did you mean",
      insert: "Insert",
      goTo: "Go to the place",
      emptyTitle: "Nothing run yet",
      emptyText: "⌘↵ runs the query. A click on a table or a field on the right inserts its name.",
      runFailed: "The query could not be sent. Try again.",
      busy: "The base is busy right now. Try again in a moment.",
      // side
      sideTabs: "Tables, saved queries and history",
      tables: "Tables",
      saved: "Saved",
      history: "History",
      findTable: "Table or field",
      more: ({ count }: { count: number }) => `+ ${count} more`,
      kind: (k: string) => ({ id: "Integer", state: "draft or final", stamp: "Stamp", formula: "Formula", json: "JSON" })[k] ?? k,
      cents2: "Cents",
      digits: ({ count }: { count: number }) => (count === 1 ? "1 decimal" : `${count} decimals`),
      refTo: ({ table }: { table: string }) => `Reference › ${table}`,
      readOnlyTitle: "Read only",
      readOnlyText: ({ base, tables }: { base: string; tables: number }) =>
        `Whoever may see ${base} may read here; changing is never possible here. The console reads the ${tables === 1 ? "1 table" : `${tables} tables`}, without trash and history.`,
      savedEmptyTitle: "Nothing saved yet",
      savedEmptyText: "“Save” at the top keeps the query in the editor.",
      savedOnlyYou: "Only for you",
      savedMeta: ({ when, rows }: { when: string; rows: number | null }) => (rows === null ? when : `${when} · ${rowsEn(rows)}`),
      justSaved: "just saved",
      rename: "Rename",
      delete: "Delete",
      moreFor: ({ name }: { name: string }) => `More for ${name}`,
      deleted: ({ name }: { name: string }) => `“${name}” deleted`,
      undo: "Undo",
      historyTitle: "Your last 50 runs",
      historyText: "Only you see them. A click loads the query into the editor without running it.",
      historyEmpty: "No runs yet.",
      loadMore: "Load more",
      moreFailed: "The list could not be loaded. Try again.",
      runRows: ({ rows, ms, cut }: { rows: number; ms: number; cut: "bytes" | "time" | null }) =>
        cut === "bytes"
          ? `${rowsEn(rows)} · cut at 1 MB`
          : cut === "time"
            ? `${rowsEn(rows)} · cut after 30 s`
            : `${rowsEn(rows)} · ${ms} ms`,
      runError: ({ line }: { line?: number }) => (line ? `Error in line ${line}` : "Error"),
      saveFailed: "The query could not be saved. Try again.",
      full: "You keep at most 100 saved queries in a base. Delete one first.",
    },
    de: {
      title: "SQL-Konsole",
      yesterday: "gestern",
      table: "Tabelle",
      newQuery: "Neue Abfrage",
      changed: "geändert",
      save: "Merken",
      saveChange: "Änderung merken",
      saveTitle: "Abfrage merken",
      name: "Name",
      cancel: "Abbrechen",
      run: "Ausführen",
      stop: "Abbrechen",
      askWith: ({ name }: { name: string }) => `Mit ${name} auswerten`,
      editor: "SQL-Abfrage",
      readOnly: "Nur lesen",
      resultTable: "Ergebnis",
      place: ({ line, column }: { line: number; column: number }) => `Zeile ${line}, Zeichen ${column}`,
      completions: ({ table }: { table: string | null }) => (table ? `Felder von ${table}` : "Tabellen und Felder"),
      completionKeys: "↵ einsetzen · Esc schließen",
      rows: rowsDe,
      resultMeta: ({ rows, ms, bytes }: { rows: number; ms: number; bytes: number }) =>
        `${rows === 1 ? "Zeile" : "Zeilen"} · ${ms.toLocaleString("de")} ms · ${sizeOf(bytes, "de")}`,
      cutMeta: ({ rows, bytes, ms }: { rows: number; ms: number; bytes: number }) =>
        `${rows === 1 ? "Zeile" : "Zeilen"} · ${sizeOf(bytes, "de")} · ${ms.toLocaleString("de")} ms`,
      cents: "Geld in Cent",
      scaled: "Dezimalzahlen als Ganzzahl",
      csv: "CSV",
      running: ({ seconds }: { seconds: string }) => `Läuft seit ${seconds} s`,
      limits: "Grenzen: 30 s · 1 MB",
      notRun: ({ ms }: { ms: number }) => `Nicht ausgeführt · ${ms.toLocaleString("de")} ms`,
      cutBytes: ({ rows }: { rows: number }) => `Das Ergebnis ist bei 1 MB abgeschnitten. Es gibt mehr als die ${rowsDe(rows)} hier.`,
      cutTime: ({ rows }: { rows: number }) => `Das Ergebnis ist nach 30 s abgeschnitten. Es kann mehr als die ${rowsDe(rows)} hier geben.`,
      cutHint: "Schränke die Abfrage mit WHERE oder LIMIT ein. Die CSV enthält genau diese Zeilen; die ganze Base holst du über",
      exportBase: "Exportieren",
      moreRows: ({ count, cut }: { count: number; cut: boolean }) =>
        `${count.toLocaleString("de")} weitere geladene Zeilen${cut ? " · danach abgeschnitten" : " · alle in der CSV"}`,
      problem: (p: SqlProblem) => `${placeDe(p)}${problemDe(p)}`,
      didYouMean: "Meintest du",
      insert: "Einsetzen",
      goTo: "Zur Stelle",
      emptyTitle: "Noch nichts ausgeführt",
      emptyText: "⌘↵ führt die Abfrage aus. Ein Klick auf eine Tabelle oder ein Feld rechts setzt den Namen ein.",
      runFailed: "Die Abfrage ließ sich nicht senden. Versuch es noch einmal.",
      busy: "Die Base ist gerade ausgelastet. Versuch es gleich noch einmal.",
      sideTabs: "Tabellen, gemerkte Abfragen und Verlauf",
      tables: "Tabellen",
      saved: "Gemerkt",
      history: "Verlauf",
      findTable: "Tabelle oder Feld",
      more: ({ count }: { count: number }) => `+ ${count} weitere`,
      kind: (k: string) => ({ id: "Ganzzahl", state: "draft oder final", stamp: "Stempel", formula: "Formel", json: "JSON" })[k] ?? k,
      cents2: "Cent",
      digits: ({ count }: { count: number }) => (count === 1 ? "1 Nachkommastelle" : `${count} Nachkommastellen`),
      refTo: ({ table }: { table: string }) => `Verweis › ${table}`,
      readOnlyTitle: "Nur lesen",
      readOnlyText: ({ base, tables }: { base: string; tables: number }) =>
        `Wer ${base} sehen darf, darf hier lesen; ändern geht hier nie. Die Konsole liest die ${tables === 1 ? "1 Tabelle" : `${tables} Tabellen`}, ohne Papierkorb und Verlauf.`,
      savedEmptyTitle: "Noch nichts gemerkt",
      savedEmptyText: "„Merken“ oben behält die Abfrage im Editor.",
      savedOnlyYou: "Nur für dich",
      savedMeta: ({ when, rows }: { when: string; rows: number | null }) => (rows === null ? when : `${when} · ${rowsDe(rows)}`),
      justSaved: "gerade gemerkt",
      rename: "Umbenennen",
      delete: "Löschen",
      moreFor: ({ name }: { name: string }) => `Mehr zu ${name}`,
      deleted: ({ name }: { name: string }) => `„${name}“ gelöscht`,
      undo: "Rückgängig",
      historyTitle: "Deine letzten 50 Läufe",
      historyText: "Nur du siehst sie. Ein Klick lädt die Abfrage in den Editor, ohne sie auszuführen.",
      historyEmpty: "Noch keine Läufe.",
      loadMore: "Weitere laden",
      moreFailed: "Die Liste ließ sich nicht laden. Versuch es noch einmal.",
      runRows: ({ rows, ms, cut }: { rows: number; ms: number; cut: "bytes" | "time" | null }) =>
        cut === "bytes"
          ? `${rowsDe(rows)} · bei 1 MB abgeschnitten`
          : cut === "time"
            ? `${rowsDe(rows)} · nach 30 s abgeschnitten`
            : `${rowsDe(rows)} · ${ms} ms`,
      runError: ({ line }: { line?: number }) => (line ? `Fehler in Zeile ${line}` : "Fehler"),
      saveFailed: "Die Abfrage ließ sich nicht merken. Versuch es noch einmal.",
      full: "Du merkst dir höchstens 100 Abfragen in einer Base. Lösch zuerst eine.",
    },
  },
});
