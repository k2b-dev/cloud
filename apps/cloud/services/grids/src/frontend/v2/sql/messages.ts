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
      today: "Today",
      yesterday: "yesterday",
      yesterdayTitle: "Yesterday",
      table: "Table",
      newQuery: "New query",
      changed: "changed",
      save: "Save",
      saveChange: "Save change",
      unchanged: "Nothing has changed since it was saved.",
      saveTitle: "Save query",
      name: "Name",
      cancel: "Cancel",
      run: "Run",
      stop: "Stop",
      moreActions: "More actions",
      askWith: ({ name }: { name: string }) => `Look at it with ${name}`,
      editor: "SQL query",
      // the foot of the names offered while typing: whose fields, or tables and fields, then the keys
      fieldsOf: "Fields of",
      names: "Tables and fields",
      namesKeys: "↵ insert · Esc close",
      resultTable: "Result",
      // result
      rows: rowsEn,
      resultMeta: ({ rows, ms, bytes }: { rows: number; ms: number; bytes: number }) =>
        `${rowsEn(rows)} · ${ms.toLocaleString("en")} ms · ${sizeOf(bytes, "en")}`,
      cutMeta: ({ rows, bytes, ms }: { rows: number; ms: number; bytes: number }) =>
        `${rowsEn(rows)} · ${sizeOf(bytes, "en")} · ${ms.toLocaleString("en")} ms`,
      cents: "Money in cents",
      scaled: "Decimals as whole numbers",
      csv: "CSV",
      running: ({ seconds }: { seconds: string }) => `Running for ${seconds} s`,
      notRun: ({ ms }: { ms: number }) => `Not run · ${ms.toLocaleString("en")} ms`,
      cutBytes: ({ rows }: { rows: number }) => `The result is cut at 1 MB. There are more than the ${rowsEn(rows)} here.`,
      cutTime: ({ rows }: { rows: number }) => `The result is cut after 30 s. There may be more than the ${rowsEn(rows)} here.`,
      cutHint: "Narrow the query down with WHERE or LIMIT. The CSV holds exactly these rows; the whole base comes with",
      exportBase: "Export",
      problem: (p: SqlProblem) => `${placeEn(p)}${problemEn(p)}`,
      didYouMean: "Did you mean",
      insert: "Insert",
      goTo: "Go to the place",
      // the result is one of the query as it was before it was changed
      outdated: "before the change",
      limit: "Up to 1 MB and 30 s",
      emptyText: "Nothing run yet.",
      runFailed: "The query could not be sent.",
      busy: "The base is busy right now.",
      // side
      sideTabs: "Tables, saved queries and history",
      tables: "Tables",
      saved: "Saved",
      history: "History",
      backToEditor: "Back to the editor",
      findTable: "Table or field",
      insertName: ({ name }: { name: string }) => `Insert ${name}`,
      noMatches: "No table or field matches.",
      clearSearch: "Reset search",
      // the fields a search found in a table past the first ones; always more than one
      moreFields: ({ count }: { count: number }) => `Show ${count} more fields`,
      noTables: "This base has no tables yet.",
      kind: (k: string) => ({ id: "Integer", state: "draft or final", stamp: "Stamp", formula: "Formula", json: "JSON" })[k] ?? k,
      cents2: "Cents",
      digits: ({ count }: { count: number }) => (count === 1 ? "1 decimal" : `${count} decimals`),
      refTo: ({ table }: { table: string }) => `Reference › ${table}`,
      savedEmpty: "Nothing saved yet. “Save” is in the menu beside “Run”.",
      savedOnlyYou: "Only you see your saved queries.",
      savedMeta: ({ when, rows }: { when: string; rows: number | null }) => (rows === null ? when : `${when} · ${rowsEn(rows)}`),
      justSaved: "just saved",
      rename: "Rename",
      delete: "Delete",
      moreFor: ({ name }: { name: string }) => `More for ${name}`,
      deleted: ({ name }: { name: string }) => `“${name}” deleted`,
      undo: "Undo",
      historyText: "Only you see your last 50 runs.",
      historyEmpty: "No runs yet.",
      loadMore: "Load more",
      moreFailed: "The list could not be loaded.",
      runsFailed: "The history was not updated.",
      retry: "Try again",
      runRows: ({ rows, ms, cut }: { rows: number; ms: number; cut: "bytes" | "time" | null }) =>
        cut === "bytes"
          ? `${rowsEn(rows)} · cut at 1 MB`
          : cut === "time"
            ? `${rowsEn(rows)} · cut after 30 s`
            : `${rowsEn(rows)} · ${ms} ms`,
      runError: ({ line }: { line?: number }) => (line ? `Error in line ${line}` : "Error"),
      saveFailed: "The query could not be saved.",
      full: "You already keep 100 saved queries in this base.",
      replaceQuestion: "Discard the changes to this query?",
      replaceText: "The other query replaces the text in the editor.",
      replace: "Discard and open",
    },
    de: {
      title: "SQL-Konsole",
      today: "Heute",
      yesterday: "gestern",
      yesterdayTitle: "Gestern",
      table: "Tabelle",
      newQuery: "Neue Abfrage",
      changed: "geändert",
      save: "Merken",
      saveChange: "Änderung merken",
      unchanged: "Seit dem Merken ist nichts geändert.",
      saveTitle: "Abfrage merken",
      name: "Name",
      cancel: "Abbrechen",
      run: "Ausführen",
      stop: "Abbrechen",
      moreActions: "Weitere Aktionen",
      askWith: ({ name }: { name: string }) => `Mit ${name} auswerten`,
      editor: "SQL-Abfrage",
      fieldsOf: "Felder von",
      names: "Tabellen und Felder",
      namesKeys: "↵ einsetzen · Esc schließen",
      resultTable: "Ergebnis",
      rows: rowsDe,
      resultMeta: ({ rows, ms, bytes }: { rows: number; ms: number; bytes: number }) =>
        `${rowsDe(rows)} · ${ms.toLocaleString("de")} ms · ${sizeOf(bytes, "de")}`,
      cutMeta: ({ rows, bytes, ms }: { rows: number; ms: number; bytes: number }) =>
        `${rowsDe(rows)} · ${sizeOf(bytes, "de")} · ${ms.toLocaleString("de")} ms`,
      cents: "Geld in Cent",
      scaled: "Dezimalzahlen als Ganzzahl",
      csv: "CSV",
      running: ({ seconds }: { seconds: string }) => `Läuft seit ${seconds} s`,
      notRun: ({ ms }: { ms: number }) => `Nicht ausgeführt · ${ms.toLocaleString("de")} ms`,
      cutBytes: ({ rows }: { rows: number }) => `Das Ergebnis ist bei 1 MB abgeschnitten. Es gibt mehr als die ${rowsDe(rows)} hier.`,
      cutTime: ({ rows }: { rows: number }) => `Das Ergebnis ist nach 30 s abgeschnitten. Es kann mehr als die ${rowsDe(rows)} hier geben.`,
      cutHint: "Schränke die Abfrage mit WHERE oder LIMIT ein. Die CSV enthält genau diese Zeilen; die ganze Base holst du über",
      exportBase: "Exportieren",
      problem: (p: SqlProblem) => `${placeDe(p)}${problemDe(p)}`,
      didYouMean: "Meintest du",
      insert: "Einsetzen",
      goTo: "Zur Stelle",
      outdated: "vor der Änderung",
      limit: "Bis 1 MB und 30 s",
      emptyText: "Noch nichts ausgeführt.",
      runFailed: "Die Abfrage ließ sich nicht senden.",
      busy: "Die Base ist gerade ausgelastet.",
      sideTabs: "Tabellen, gemerkte Abfragen und Verlauf",
      tables: "Tabellen",
      saved: "Gemerkt",
      history: "Verlauf",
      backToEditor: "Zurück zum Editor",
      findTable: "Tabelle oder Feld",
      insertName: ({ name }: { name: string }) => `${name} einsetzen`,
      noMatches: "Keine Tabelle und kein Feld passt.",
      clearSearch: "Suche zurücksetzen",
      moreFields: ({ count }: { count: number }) => `${count} weitere Felder zeigen`,
      noTables: "Diese Base hat noch keine Tabellen.",
      kind: (k: string) => ({ id: "Ganzzahl", state: "draft oder final", stamp: "Stempel", formula: "Formel", json: "JSON" })[k] ?? k,
      cents2: "Cent",
      digits: ({ count }: { count: number }) => (count === 1 ? "1 Nachkommastelle" : `${count} Nachkommastellen`),
      refTo: ({ table }: { table: string }) => `Verweis › ${table}`,
      savedEmpty: "Noch nichts gemerkt. „Merken“ steht im Menü neben „Ausführen“.",
      savedOnlyYou: "Nur du siehst deine gemerkten Abfragen.",
      savedMeta: ({ when, rows }: { when: string; rows: number | null }) => (rows === null ? when : `${when} · ${rowsDe(rows)}`),
      justSaved: "gerade gemerkt",
      rename: "Umbenennen",
      delete: "Löschen",
      moreFor: ({ name }: { name: string }) => `Mehr zu ${name}`,
      deleted: ({ name }: { name: string }) => `„${name}“ gelöscht`,
      undo: "Rückgängig",
      historyText: "Nur du siehst deine letzten 50 Läufe.",
      historyEmpty: "Noch keine Läufe.",
      loadMore: "Weitere laden",
      moreFailed: "Die Liste ließ sich nicht laden.",
      runsFailed: "Verlauf nicht aktualisiert.",
      retry: "Erneut versuchen",
      runRows: ({ rows, ms, cut }: { rows: number; ms: number; cut: "bytes" | "time" | null }) =>
        cut === "bytes"
          ? `${rowsDe(rows)} · bei 1 MB abgeschnitten`
          : cut === "time"
            ? `${rowsDe(rows)} · nach 30 s abgeschnitten`
            : `${rowsDe(rows)} · ${ms} ms`,
      runError: ({ line }: { line?: number }) => (line ? `Fehler in Zeile ${line}` : "Fehler"),
      saveFailed: "Die Abfrage ließ sich nicht merken.",
      full: "Du hast in dieser Base schon 100 Abfragen gemerkt.",
      replaceQuestion: "Änderungen an der Abfrage verwerfen?",
      replaceText: "Die andere Abfrage ersetzt den Text im Editor.",
      replace: "Verwerfen und öffnen",
    },
  },
});
