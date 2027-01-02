/**
 * Suggestions for the functions of a formula in a cell of a table, wherever one fits (see `suggestionsAt`). Accepting one
 * writes the call with a place for each argument: `SUM(${1:Column})` selects `Column`, and Tab goes on to the next.
 *
 * The functions are those of `FUNCTIONS` in `../formula.ts`, which calculates them. Keep the two in step.
 */
import { type Completion, type CompletionContext, type CompletionResult, snippetCompletion } from "@codemirror/autocomplete";
import { withIcon } from "@k2b/editor/markdown";
import { i18n } from "@k2b/stdlib";
import { type FormulaCaret, formulaSection, pageLanguage, suggestionsAt, type WaitingCompletion } from "./_lib/formula-caret";

type Formula = {
  /** Function name as it appears in the formula source. */
  name: string;
  /** Snippet body inside the parens. `${1:foo}` are tab-stops the
   *  user can step through after accepting. */
  args: string;
  /** Tabler icon — categorises functions visually. */
  icon: string;
};

const FORMULAS: Formula[] = [
  // Math ─────────────────────────────────────────────────────────
  { name: "ROUND", args: "${1:value}, ${2:2}", icon: "ti-math-function" },
  { name: "ROUNDUP", args: "${1:value}, ${2:0}", icon: "ti-math-function" },
  { name: "ROUNDDOWN", args: "${1:value}, ${2:0}", icon: "ti-math-function" },
  { name: "ABS", args: "${1:value}", icon: "ti-math-function" },
  { name: "SQRT", args: "${1:value}", icon: "ti-math-function" },
  { name: "POW", args: "${1:base}, ${2:exp}", icon: "ti-math-function" },
  { name: "MOD", args: "${1:a}, ${2:b}", icon: "ti-math-function" },
  // Column aggregates ────────────────────────────────────────────
  { name: "SUM", args: "${1:Column}", icon: "ti-sum" },
  { name: "AVG", args: "${1:Column}", icon: "ti-math-avg" },
  { name: "MEAN", args: "${1:Column}", icon: "ti-math-avg" },
  { name: "MIN", args: "${1:Column}", icon: "ti-math-min" },
  { name: "MAX", args: "${1:Column}", icon: "ti-math-max" },
  { name: "COUNT", args: "${1:Column}", icon: "ti-tallymark-4" },
  { name: "MEDIAN", args: "${1:Column}", icon: "ti-math-avg" },
  { name: "UNIQUE", args: "${1:Column}", icon: "ti-fingerprint" },
  { name: "STDEV", args: "${1:Column}", icon: "ti-chart-bar" },
  { name: "COUNTIF", args: "${1:Column}, ${2:'value'}", icon: "ti-tallymark-4" },
  { name: "SUMIF", args: "${1:SumCol}, ${2:CondCol}, ${3:'value'}", icon: "ti-sum" },
  { name: "PRODUCT", args: "${1:Column}", icon: "ti-x" },
  { name: "RANK", args: "${1:number}, ${2:Column}", icon: "ti-trophy" },
  { name: "COUNTIFS", args: '${1:Column}, ${2:"value"}', icon: "ti-tallymark-4" },
  { name: "SUMIFS", args: '${1:SumCol}, ${2:Column}, ${3:"value"}', icon: "ti-sum" },
  { name: "LOOKUP", args: "${1:value}, ${2:SearchCol}, ${3:ResultCol}", icon: "ti-zoom" },
  // Sugar ────────────────────────────────────────────────────────
  { name: "PERCENT", args: "${1:part}, ${2:total}", icon: "ti-percentage" },
  { name: "PROGRESS", args: "${1:done}, ${2:total}", icon: "ti-progress" },
  // Row aggregates ───────────────────────────────────────────────
  { name: "ROWSUM", args: "", icon: "ti-sum" },
  { name: "ROWAVG", args: "", icon: "ti-math-avg" },
  { name: "ROWMEAN", args: "", icon: "ti-math-avg" },
  // Conditional ──────────────────────────────────────────────────
  { name: "IF", args: "${1:condition}, ${2:then}, ${3:else}", icon: "ti-git-branch" },
  { name: "IFS", args: "${1:condition}, ${2:value}, ${3:else}", icon: "ti-git-branch" },
  { name: "IFEMPTY", args: "${1:value}, ${2:fallback}", icon: "ti-git-branch" },
  { name: "IFERROR", args: "${1:value}, ${2:fallback}", icon: "ti-git-branch" },
  // Logical ──────────────────────────────────────────────────────
  { name: "AND", args: "${1:a}, ${2:b}", icon: "ti-logic-and" },
  { name: "OR", args: "${1:a}, ${2:b}", icon: "ti-logic-or" },
  { name: "NOT", args: "${1:value}", icon: "ti-logic-not" },
  { name: "CONTAINS", args: "${1:haystack}, ${2:'needle'}", icon: "ti-search" },
  // Text ─────────────────────────────────────────────────────────
  { name: "CONCAT", args: "${1:a}, ${2:b}", icon: "ti-typography" },
  { name: "JOIN", args: '${1:Column}, ${2:", "}', icon: "ti-link" },
  { name: "UPPER", args: "${1:text}", icon: "ti-letter-case-upper" },
  { name: "LOWER", args: "${1:text}", icon: "ti-letter-case-lower" },
  { name: "TRIM", args: "${1:text}", icon: "ti-typography" },
  { name: "LEFT", args: "${1:text}, ${2:n}", icon: "ti-cut" },
  { name: "RIGHT", args: "${1:text}, ${2:n}", icon: "ti-cut" },
  { name: "LEN", args: "${1:text}", icon: "ti-ruler-measure" },
  { name: "SUBSTRING", args: "${1:text}, ${2:start}, ${3:length}", icon: "ti-cut" },
  { name: "REPLACE", args: "${1:text}, ${2:'search'}, ${3:'replacement'}", icon: "ti-replace" },
  // Date / time ──────────────────────────────────────────────────
  { name: "NOW", args: "", icon: "ti-clock" },
  { name: "TODAY", args: "", icon: "ti-calendar" },
  { name: "DATEDIFF", args: "${1:'2026-01-01'}, ${2:'2026-12-31'}, ${3:'d'}", icon: "ti-calendar-stats" },
  { name: "DATEADD", args: '${1:Date}, ${2:1}, ${3:"months"}', icon: "ti-calendar-plus" },
  { name: "YEAR", args: "${1:Date}", icon: "ti-calendar" },
  { name: "MONTH", args: "${1:Date}", icon: "ti-calendar" },
  { name: "DAY", args: "${1:Date}", icon: "ti-calendar" },
  { name: "WEEKDAY", args: "${1:Date}", icon: "ti-calendar-week" },
  { name: "WEEK", args: "${1:Date}", icon: "ti-calendar-week" },
];

/** Signatures of the functions in the note's language; the function names stay as the formula language spells them. */
const formulaHelp = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      ROUND: "(number, digits) — rounds to that many decimals",
      ROUNDUP: "(number, digits?) — ROUNDUP(2.31, 1) is 2.4",
      ROUNDDOWN: "(number, digits?) — ROUNDDOWN(2.3) is 2",
      ABS: "(number) — without its sign",
      SQRT: "(number) — square root",
      POW: "(base, exp) — power",
      MOD: "(a, b) — remainder",
      SUM: "(column) — sum of column",
      AVG: "(column) — average of column",
      MEAN: "(column) — alias for AVG",
      MIN: "(column) — minimum of column",
      MAX: "(column) — maximum of column",
      COUNT: "(column) — non-empty count",
      MEDIAN: "(column) — median of column",
      UNIQUE: "(column) — distinct non-empty count",
      STDEV: "(column) — sample standard deviation",
      COUNTIF: "(column, value) — count matching cells",
      SUMIF: "(sumCol, condCol, value) — conditional sum",
      PRODUCT: "(column) — multiplies: PRODUCT(D2:D5)",
      RANK: "(number, column) — place: RANK(C2, C:C)",
      COUNTIFS: '(column, value, ...) — COUNTIFS(C, ">9")',
      SUMIFS: "(sum, column, value, ...) — SUMIFS(D, C, 5)",
      LOOKUP: '(value, search, result) — LOOKUP("Ada", A, C)',
      PERCENT: "(part, total) — rounded percent",
      PROGRESS: "(ratio) or (done, total) — progress bar",
      ROWSUM: "() — sum of other cells in row",
      ROWAVG: "() — average of other cells in row",
      ROWMEAN: "() — alias for ROWAVG",
      IF: "(cond, then, else) — one value or the other",
      IFS: '(cond, value, ...) — IFS(C2 > 9, "A", "B")',
      IFEMPTY: "(value, fallback) — the fallback for an empty value",
      IFERROR: "(value, fallback) — the fallback for an error",
      AND: "(a, b, ...) — all truthy",
      OR: "(a, b, ...) — any truthy",
      NOT: "(a) — invert truthiness",
      CONTAINS: "(haystack, needle) — substring match",
      CONCAT: "(...parts) — join strings",
      JOIN: '(column, separator?) — JOIN(A, ", ")',
      UPPER: "(text) — uppercase",
      LOWER: "(text) — lowercase",
      TRIM: "(text) — strip whitespace",
      LEFT: "(text, n) — first n chars",
      RIGHT: "(text, n) — last n chars",
      LEN: "(text) — character count",
      SUBSTRING: "(text, start, length) — part of a text, counted from 0",
      REPLACE: "(text, search, replacement) — replaces part of a text",
      NOW: "() — current YYYY-MM-DD HH:MM:SS",
      TODAY: "() — current YYYY-MM-DD",
      DATEDIFF: "(d1, d2, unit?) — date diff (d/h/m/s/ms)",
      DATEADD: "(date, count, unit?) — DATEADD(C2, 7)",
      YEAR: '(date) — YEAR("2026-10-12") is 2026',
      MONTH: '(date) — MONTH("2026-10-12") is 10',
      DAY: '(date) — DAY("2026-10-12") is 12',
      WEEKDAY: "(date) — Monday is 1: WEEKDAY(C2)",
      WEEK: "(date) — ISO week: WEEK(C2)",
    },
    de: {
      ROUND: "(Zahl, Stellen) — auf so viele Stellen runden",
      ROUNDUP: "(Zahl, Stellen?) — ROUNDUP(2.31, 1) ist 2,4",
      ROUNDDOWN: "(Zahl, Stellen?) — ROUNDDOWN(2.3) ist 2",
      ABS: "(Zahl) — Betrag ohne Vorzeichen",
      SQRT: "(Zahl) — Quadratwurzel",
      POW: "(Basis, Exponent) — Potenz",
      MOD: "(a, b) — Rest",
      SUM: "(Spalte) — Summe der Spalte",
      AVG: "(Spalte) — Mittelwert der Spalte",
      MEAN: "(Spalte) — wie AVG",
      MIN: "(Spalte) — kleinster Wert der Spalte",
      MAX: "(Spalte) — größter Wert der Spalte",
      COUNT: "(Spalte) — nicht leere Zellen",
      MEDIAN: "(Spalte) — Median der Spalte",
      UNIQUE: "(Spalte) — verschiedene Werte",
      STDEV: "(Spalte) — Standardabweichung",
      COUNTIF: "(Spalte, Wert) — passende Zellen zählen",
      SUMIF: "(Summenspalte, Bedingungsspalte, Wert) — bedingte Summe",
      PRODUCT: "(Spalte) — malnehmen: PRODUCT(D2:D5)",
      RANK: "(Zahl, Spalte) — Platz: RANK(C2, C:C)",
      COUNTIFS: '(Spalte, Wert, ...) — COUNTIFS(C, ">9")',
      SUMIFS: "(Summe, Spalte, Wert, ...) — SUMIFS(D, C, 5)",
      LOOKUP: '(Wert, Suche, Ergebnis) — LOOKUP("Ada", A, C)',
      PERCENT: "(Teil, Gesamt) — gerundete Prozent",
      PROGRESS: "(Anteil) oder (erledigt, gesamt) — Fortschrittsbalken",
      ROWSUM: "() — Summe der übrigen Zellen der Zeile",
      ROWAVG: "() — Mittelwert der übrigen Zellen der Zeile",
      ROWMEAN: "() — wie ROWAVG",
      IF: "(Bedingung, dann, sonst) — der eine oder der andere Wert",
      IFS: '(Bedingung, Wert, ...) — IFS(C2 > 9, "A", "B")',
      IFEMPTY: "(Wert, Ersatz) — der Ersatz für einen leeren Wert",
      IFERROR: "(Wert, Ersatz) — der Ersatz für einen Fehler",
      AND: "(a, b, ...) — alle wahr",
      OR: "(a, b, ...) — mindestens eins wahr",
      NOT: "(a) — Wahrheitswert umkehren",
      CONTAINS: "(Text, Suchtext) — enthält den Text",
      CONCAT: "(...Teile) — Texte verbinden",
      JOIN: '(Spalte, Trennzeichen?) — JOIN(A, ", ")',
      UPPER: "(Text) — Großbuchstaben",
      LOWER: "(Text) — Kleinbuchstaben",
      TRIM: "(Text) — Leerraum entfernen",
      LEFT: "(Text, n) — erste n Zeichen",
      RIGHT: "(Text, n) — letzte n Zeichen",
      LEN: "(Text) — Anzahl der Zeichen",
      SUBSTRING: "(Text, Start, Länge) — Teil eines Textes, ab 0 gezählt",
      REPLACE: "(Text, Suche, Ersatz) — Teil eines Textes ersetzen",
      NOW: "() — aktuell JJJJ-MM-TT HH:MM:SS",
      TODAY: "() — aktuell JJJJ-MM-TT",
      DATEDIFF: "(d1, d2, Einheit?) — Datumsabstand (d/h/m/s/ms)",
      DATEADD: "(Datum, Anzahl, Einheit?) — DATEADD(C2, 7)",
      YEAR: '(Datum) — YEAR("2026-10-12") ist 2026',
      MONTH: '(Datum) — MONTH("2026-10-12") ist 10',
      DAY: '(Datum) — DAY("2026-10-12") ist 12',
      WEEKDAY: "(Datum) — Montag ist 1: WEEKDAY(C2)",
      WEEK: "(Datum) — ISO-Kalenderwoche: WEEK(C2)",
    },
  },
});

/** Snippet template. Does NOT include the leading `=` because the
 *  `from` position in the CompletionResult is anchored AFTER the
 *  `=` the user already typed — CM's prefix-filter compares the
 *  typed name fragment against `label` ("SUM", "AVG", …), and on
 *  acceptance only the text between `from` and the cursor is
 *  replaced. The user's typed `=` stays in place. The trailing
 *  `${0}` parks the final cursor outside the parens. */
const buildSnippet = (f: Formula): string => (f.args.length === 0 ? `${f.name}()` : `${f.name}(${f.args})\${0}`);

const COMMON = ["SUM", "AVG", "COUNT", "MIN", "MAX", "IF", "ROUND", "TODAY"];

const COMPLETIONS: Completion[] = FORMULAS.map((f) =>
  withIcon(snippetCompletion(buildSnippet(f), { label: f.name, type: "function" }), f.icon),
).sort((a, b) => place(a) - place(b));
/** The often used ones come first, so `=SU` offers SUM before SUBSTRING. */
function place({ label }: Completion): number {
  const at = COMMON.indexOf(label);
  return at < 0 ? COMMON.length : at;
}

const help = () => formulaHelp.resolve(pageLanguage()).t as Readonly<Record<string, string>>;

/** The function around the caret, with its arguments and what it does; for a formula that has no result yet. */
export const functionHelp = ({ place }: Pick<FormulaCaret, "place">): string | null => {
  const detail = place.call && help()[place.call.name];
  return detail ? `${place.call!.name}${detail}` : null;
};

export const tableFormulaCompletionSource = (context: CompletionContext): CompletionResult | null => {
  const at = suggestionsAt(context);
  if (!at || at.quoted) return null;
  const { typed, complete } = at;
  const details = help();
  /** 0 for the name itself, 1 for a word of the explanation, such as "sum" for AVG; null for no match. */
  const match = (name: string): number | null => {
    if (name.toLowerCase().startsWith(typed)) return 0;
    const words = details[name]!.toLowerCase().split(/[^\p{L}]+/u);
    return typed.length > 2 && words.some((word) => word.startsWith(typed)) ? 1 : null;
  };
  const options = COMPLETIONS.flatMap((completion): (WaitingCompletion & { order: number })[] => {
    const order = match(completion.label);
    if (order === null) return [];
    const section = formulaSection(!typed && COMMON.includes(completion.label) ? "common" : "functions", typed);
    return [{ ...completion, detail: details[completion.label], section, order, ...(complete ? { waits: true } : {}) }];
  }).sort((a, b) => a.order - b.order);
  if (!options.length) return null;
  return {
    from: at.from,
    to: context.pos,
    options,
    filter: false,
    update: (_result, _from, _to, context) => tableFormulaCompletionSource(context),
  };
};
