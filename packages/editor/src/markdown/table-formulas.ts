/**
 * Autocomplete für `=FORMULA(...)` in Markdown-Tabellenzellen.
 *
 * Trigger: cursor is inside a table cell whose typed content so far
 * begins with `=` (optionally followed by an in-progress function
 * name). Accepting a suggestion expands to a full call template
 * with tab-stops for arguments — e.g. `=SUM(${1:Column})` lands
 * the cursor inside the parens with the column-name placeholder
 * already selected for replacement.
 *
 * Functions mirror the registry in
 * `@k2b/editor/formula` (the same module
 * that EVALUATES the formulas in both edit-mode preview and
 * read-mode rendering). Keep them in sync when new functions are
 * added there.
 *
 * # Scope detection
 *
 * We don't lean on the Lezer-markdown `Table` / `TableRow` /
 * `TableCell` nodes because they require the table to be
 * structurally complete to be emitted — while the user is actively
 * typing a new row (no separator line yet, or a cell being filled
 * mid-edit) the parser often hasn't promoted the lines to a Table
 * node yet, and the completions wouldn't fire. The structural
 * heuristic is more robust:
 *
 *   1. Current line begins AND ends with `|` after trimming
 *   2. Current line is NOT the separator row (`|---|---|`)
 *   3. The cell the cursor sits in (text between the nearest `|`
 *      before the cursor and the cursor itself) trims to `=<partial>`
 *
 * All three checks are O(line length) — cheap.
 */
import { type Completion, type CompletionContext, type CompletionResult, snippetCompletion } from "@codemirror/autocomplete";
import { cellTextBeforeCursor, isTableRow, withIcon } from "@k2b/editor/markdown";
import { i18n } from "@k2b/stdlib";

type Formula = {
  /** Function name as it appears in the formula source. */
  name: string;
  /** Signature shown inline as the option detail. */
  detail: string;
  /** Snippet body inside the parens. `${1:foo}` are tab-stops the
   *  user can step through after accepting. */
  args: string;
  /** Tabler icon — categorises functions visually. */
  icon: string;
};

/** Registry — keep in sync with `FUNCTIONS` in `../formula.ts`. */
const FORMULAS: Formula[] = [
  // Math ─────────────────────────────────────────────────────────
  { name: "ROUND", detail: "(number, digits)", args: "${1:value}, ${2:2}", icon: "ti-math-function" },
  { name: "ROUNDUP", detail: "(number, digits?) — ROUNDUP(2.31, 1) is 2.4", args: "${1:value}, ${2:0}", icon: "ti-math-function" },
  { name: "ROUNDDOWN", detail: "(number, digits?) — ROUNDDOWN(2.3) is 2", args: "${1:value}, ${2:0}", icon: "ti-math-function" },
  { name: "ABS", detail: "(number)", args: "${1:value}", icon: "ti-math-function" },
  { name: "SQRT", detail: "(number) — square root", args: "${1:value}", icon: "ti-math-function" },
  { name: "POW", detail: "(base, exp) — power", args: "${1:base}, ${2:exp}", icon: "ti-math-function" },
  { name: "MOD", detail: "(a, b) — remainder", args: "${1:a}, ${2:b}", icon: "ti-math-function" },
  // Column aggregates ────────────────────────────────────────────
  { name: "SUM", detail: "(column) — sum of column", args: "${1:Column}", icon: "ti-sum" },
  { name: "AVG", detail: "(column) — average of column", args: "${1:Column}", icon: "ti-math-avg" },
  { name: "MEAN", detail: "(column) — alias for AVG", args: "${1:Column}", icon: "ti-math-avg" },
  { name: "MIN", detail: "(column) — minimum of column", args: "${1:Column}", icon: "ti-math-min" },
  { name: "MAX", detail: "(column) — maximum of column", args: "${1:Column}", icon: "ti-math-max" },
  { name: "COUNT", detail: "(column) — non-empty count", args: "${1:Column}", icon: "ti-tallymark-4" },
  { name: "MEDIAN", detail: "(column) — median of column", args: "${1:Column}", icon: "ti-math-avg" },
  { name: "UNIQUE", detail: "(column) — distinct non-empty count", args: "${1:Column}", icon: "ti-fingerprint" },
  { name: "STDEV", detail: "(column) — sample standard deviation", args: "${1:Column}", icon: "ti-chart-bar" },
  { name: "COUNTIF", detail: "(column, value) — count matching cells", args: "${1:Column}, ${2:'value'}", icon: "ti-tallymark-4" },
  { name: "SUMIF", detail: "(sumCol, condCol, value) — conditional sum", args: "${1:SumCol}, ${2:CondCol}, ${3:'value'}", icon: "ti-sum" },
  { name: "PRODUCT", detail: "(column) — multiplies: PRODUCT(D2:D5)", args: "${1:Column}", icon: "ti-x" },
  {
    name: "RANK",
    detail: "(number, column) — place: RANK(C2, C:C)",
    args: "${1:number}, ${2:Column}",
    icon: "ti-trophy",
  },
  {
    name: "COUNTIFS",
    detail: '(column, value, ...) — COUNTIFS(C, ">9")',
    args: '${1:Column}, ${2:"value"}',
    icon: "ti-tallymark-4",
  },
  {
    name: "SUMIFS",
    detail: "(sum, column, value, ...) — SUMIFS(D, C, 5)",
    args: '${1:SumCol}, ${2:Column}, ${3:"value"}',
    icon: "ti-sum",
  },
  {
    name: "LOOKUP",
    detail: '(value, search, result) — LOOKUP("Ada", A, C)',
    args: "${1:value}, ${2:SearchCol}, ${3:ResultCol}",
    icon: "ti-zoom",
  },
  // Sugar ────────────────────────────────────────────────────────
  { name: "PERCENT", detail: "(part, total) — rounded percent", args: "${1:part}, ${2:total}", icon: "ti-percentage" },
  { name: "PROGRESS", detail: "(ratio) or (done, total) — progress bar", args: "${1:done}, ${2:total}", icon: "ti-progress" },
  // Row aggregates ───────────────────────────────────────────────
  { name: "ROWSUM", detail: "() — sum of other cells in row", args: "", icon: "ti-sum" },
  { name: "ROWAVG", detail: "() — average of other cells in row", args: "", icon: "ti-math-avg" },
  { name: "ROWMEAN", detail: "() — alias for ROWAVG", args: "", icon: "ti-math-avg" },
  // Conditional ──────────────────────────────────────────────────
  { name: "IF", detail: "(cond, then, else)", args: "${1:condition}, ${2:then}, ${3:else}", icon: "ti-git-branch" },
  {
    name: "IFS",
    detail: '(cond, value, ...) — IFS(C2 > 9, "A", "B")',
    args: "${1:condition}, ${2:value}, ${3:else}",
    icon: "ti-git-branch",
  },
  { name: "IFEMPTY", detail: "(value, fallback)", args: "${1:value}, ${2:fallback}", icon: "ti-git-branch" },
  { name: "IFERROR", detail: "(value, fallback)", args: "${1:value}, ${2:fallback}", icon: "ti-git-branch" },
  // Logical ──────────────────────────────────────────────────────
  { name: "AND", detail: "(a, b, ...) — all truthy", args: "${1:a}, ${2:b}", icon: "ti-logic-and" },
  { name: "OR", detail: "(a, b, ...) — any truthy", args: "${1:a}, ${2:b}", icon: "ti-logic-or" },
  { name: "NOT", detail: "(a) — invert truthiness", args: "${1:value}", icon: "ti-logic-not" },
  { name: "CONTAINS", detail: "(haystack, needle) — substring match", args: "${1:haystack}, ${2:'needle'}", icon: "ti-search" },
  // Text ─────────────────────────────────────────────────────────
  { name: "CONCAT", detail: "(...parts) — join strings", args: "${1:a}, ${2:b}", icon: "ti-typography" },
  { name: "JOIN", detail: '(column, separator?) — JOIN(A, ", ")', args: '${1:Column}, ${2:", "}', icon: "ti-link" },
  { name: "UPPER", detail: "(text) — uppercase", args: "${1:text}", icon: "ti-letter-case-upper" },
  { name: "LOWER", detail: "(text) — lowercase", args: "${1:text}", icon: "ti-letter-case-lower" },
  { name: "TRIM", detail: "(text) — strip whitespace", args: "${1:text}", icon: "ti-typography" },
  { name: "LEFT", detail: "(text, n) — first n chars", args: "${1:text}, ${2:n}", icon: "ti-cut" },
  { name: "RIGHT", detail: "(text, n) — last n chars", args: "${1:text}, ${2:n}", icon: "ti-cut" },
  { name: "LEN", detail: "(text) — character count", args: "${1:text}", icon: "ti-ruler-measure" },
  { name: "SUBSTRING", detail: "(text, start, length)", args: "${1:text}, ${2:start}, ${3:length}", icon: "ti-cut" },
  { name: "REPLACE", detail: "(text, search, replacement)", args: "${1:text}, ${2:'search'}, ${3:'replacement'}", icon: "ti-replace" },
  // Date / time ──────────────────────────────────────────────────
  { name: "NOW", detail: "() — current YYYY-MM-DD HH:MM:SS", args: "", icon: "ti-clock" },
  { name: "TODAY", detail: "() — current YYYY-MM-DD", args: "", icon: "ti-calendar" },
  {
    name: "DATEDIFF",
    detail: "(d1, d2, unit?) — date diff (d/h/m/s/ms)",
    args: "${1:'2026-01-01'}, ${2:'2026-12-31'}, ${3:'d'}",
    icon: "ti-calendar-stats",
  },
  {
    name: "DATEADD",
    detail: "(date, count, unit?) — DATEADD(C2, 7)",
    args: '${1:Date}, ${2:1}, ${3:"months"}',
    icon: "ti-calendar-plus",
  },
  { name: "YEAR", detail: '(date) — YEAR("2026-10-12") is 2026', args: "${1:Date}", icon: "ti-calendar" },
  { name: "MONTH", detail: '(date) — MONTH("2026-10-12") is 10', args: "${1:Date}", icon: "ti-calendar" },
  { name: "DAY", detail: '(date) — DAY("2026-10-12") is 12', args: "${1:Date}", icon: "ti-calendar" },
  { name: "WEEKDAY", detail: "(date) — Monday is 1: WEEKDAY(C2)", args: "${1:Date}", icon: "ti-calendar-week" },
  { name: "WEEK", detail: "(date) — ISO week: WEEK(C2)", args: "${1:Date}", icon: "ti-calendar-week" },
];

/** Signatures of the functions in the note's language; the function names stay as the formula language spells them. */
const formulaHelp = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      ROUND: "(number, digits)",
      ROUNDUP: "(number, digits?) — ROUNDUP(2.31, 1) is 2.4",
      ROUNDDOWN: "(number, digits?) — ROUNDDOWN(2.3) is 2",
      ABS: "(number)",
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
      IF: "(cond, then, else)",
      IFS: '(cond, value, ...) — IFS(C2 > 9, "A", "B")',
      IFEMPTY: "(value, fallback)",
      IFERROR: "(value, fallback)",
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
      SUBSTRING: "(text, start, length)",
      REPLACE: "(text, search, replacement)",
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
      ROUND: "(Zahl, Stellen)",
      ROUNDUP: "(Zahl, Stellen?) — ROUNDUP(2.31, 1) ist 2,4",
      ROUNDDOWN: "(Zahl, Stellen?) — ROUNDDOWN(2.3) ist 2",
      ABS: "(Zahl)",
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
      IF: "(Bedingung, dann, sonst)",
      IFS: '(Bedingung, Wert, ...) — IFS(C2 > 9, "A", "B")',
      IFEMPTY: "(Wert, Ersatz)",
      IFERROR: "(Wert, Ersatz)",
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
      SUBSTRING: "(Text, Start, Länge)",
      REPLACE: "(Text, Suche, Ersatz)",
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

/** Ranked first among equal matches, so `=SU` offers SUM before SUBSTRING. */
const COMMON = new Set(["SUM", "AVG", "MIN", "MAX", "COUNT"]);

const COMPLETIONS: Completion[] = FORMULAS.map((f) => {
  const c = snippetCompletion(buildSnippet(f), {
    label: f.name,
    type: "function",
    detail: f.detail,
    boost: COMMON.has(f.name) ? 1 : 0,
  });
  withIcon(c, f.icon);
  return c;
});

/**
 * Completion source. Wire into `autocompletion({override: […]})`.
 *
 * # Two-stage filter for hot-path performance
 *
 * Per keystroke, MOST users are NOT inside a table cell. Doing
 * `lineAt` + `isTableRow` + `cellTextBeforeCursor` on every
 * keystroke would burn CPU for nothing. We bail early via the
 * cheapest possible check first:
 *
 *   1. `matchBefore(/=\w*\$/)` — the cursor must be on text that
 *      ends with `=<word>`. If not, return null immediately. This
 *      is the same `Line.text.search()` call CM does internally;
 *      sub-millisecond on any sane line length.
 *
 *   2. ONLY THEN do we verify the line is a table row AND the cell
 *      content matches the formula pattern.
 *
 * Without this two-stage filter the source was the dominant
 * per-keystroke cost in ordinary text (it always called
 * `lineAt` + ran a regex over the full line, even when typing in
 * a plain paragraph far from any table).
 */
export const tableFormulaCompletionSource = (context: CompletionContext): CompletionResult | null => {
  // Stage 1 — cheap: must be typing something that ends in `=<word>`.
  const word = context.matchBefore(/=\w*/);
  if (!word) return null;

  // Stage 2 — confirm we're in a table cell.
  const line = context.state.doc.lineAt(context.pos);
  if (!isTableRow(line.text)) return null;

  const cursorCol = context.pos - line.from;
  const cell = cellTextBeforeCursor(line.text, cursorCol);
  if (!cell) return null;

  // Cell content must START with `=` (after optional whitespace).
  // Once the user types `(` or any non-word char, this source
  // stops firing (correct — they're inside an argument list, not
  // picking a function).
  if (!/^\s*=\w*$/.test(cell.text)) return null;

  const help = formulaHelp.resolve(typeof document === "undefined" ? ["en"] : [document.documentElement.lang || "en"]).t;

  // Anchor `from` AFTER the `=` so CM's prefix-filter sees just the
  // function-name fragment (e.g. "SU" → "SUM"). Anchoring at the `=`
  // would force the labels to start with `=`, which they don't, so
  // CM would silently drop every option → empty popup.
  return {
    from: word.from + 1,
    to: context.pos,
    options: COMPLETIONS.map((completion) => ({
      ...completion,
      detail: help[completion.label as keyof typeof help],
    })),
    validFor: /^\w*$/,
  };
};
