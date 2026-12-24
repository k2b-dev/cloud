/**
 * Reads the number in a table cell the way people write it: `1234.5`, `1,234.5`, `1.234,5`, `1 234,5`, each also with a
 * sign, a currency, a percent sign, or a unit. The digits themselves are read by the strict locale reader of
 * `@k2b/stdlib`, once with a decimal comma and once with a decimal point. If only one of the two accepts them, the
 * number is certain. A cell is never read in part: `10-20` is unreadable, not 10.
 */
import { decimalParse } from "@k2b/stdlib";

/** The character that starts the decimals: a comma in `1.234,5`, a point in `1,234.5`. */
export type DecimalMark = "comma" | "point";

export type NumberReading =
  /** Does not start with a number. */
  | { kind: "text" }
  /** Starts with a number, but is not one number: `10-20`, `1 h 30 min`, `12.10.2026`. */
  | { kind: "unreadable" }
  /** `whole`: the text is nothing but the number. `mark`: how it writes decimals, when the text shows it. */
  | { kind: "number"; value: number; whole: boolean; mark?: DecimalMark }
  /** One separator before exactly three digits, `1.234` or `1,234`: the two values it can have. */
  | { kind: "either"; point: number; comma: number; whole: boolean };

const TEXT: NumberReading = { kind: "text" };
const UNREADABLE: NumberReading = { kind: "unreadable" };

/** Text that is one number as formulas write it, and nothing else. Each digit has one place in the pattern, so a long
 *  run of digits never backtracks. */
export const PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
/** A plain number whose point could also separate thousands. */
export const POINT_OR_THOUSANDS = /^[+-]?[1-9]\d{0,2}\.\d{3}$/;

// Hyphen, non-breaking hyphen, figure dash, en dash and the minus sign: what people and spreadsheets put for a minus.
const DASH = "\\-\\u2010-\\u2013\\u2212";
// Codes only where they do not double as words: `TOP 10` and `ALL 5` are labels.
const CURRENCY = "(?:[A-Z]{0,3}\\p{Sc}|(?:EUR|USD|GBP|CHF|JPY|CNY|SEK|NOK|DKK|PLN|CZK|HUF|CAD|AUD|NZD|INR)(?!\\p{L}))";
const CELL = new RegExp(`^([+${DASH}])? ?(${CURRENCY})? ?([+${DASH}])? ?([.,]?\\d[\\d.,'’ ]*)([^]*)$`, "u");
/** Thousands split by one kind of space or apostrophe, before the decimals or the end. */
const SPACED_THOUSANDS = /^\d{1,3}([ '’])\d{3}(?:\1\d{3})*(?=[.,]|$)/;
/** A price without cents: `5,- €` and `5.–`. */
const NO_CENTS = new RegExp(`^[.,][${DASH}\\u2014]+`, "u");
/** A minus behind the number, as some exports write it, or an open range. */
const TRAILING_DASH = new RegExp(`^[${DASH}\\u2014](?=$| |\\p{Sc})`, "u");
const ORDINAL = /^\. *\p{L}/u;
const DIGIT_OR_FRACTION = /[\d\u00bc-\u00be\u2150-\u215e]/;

const readAs = (digits: string, locale: "de-DE" | "en-US"): number | null => {
  try {
    const { numerator, denominator } = decimalParse(digits, { locale });
    return Number(numerator) / Number(denominator);
  } catch {
    // The reader refuses digits that do not follow the locale; that is the answer here.
    return null;
  }
};

/** What follows the number holds no second one. Digits in a unit (`m2`, `CO2`), in a remark in parentheses, and behind
 *  a rate (`5.50 €/100 g`) belong to the text. */
const isUnitOrRemark = (rest: string): boolean =>
  !TRAILING_DASH.test(rest) &&
  !ORDINAL.test(rest) &&
  !DIGIT_OR_FRACTION.test(
    rest
      .replace(NO_CENTS, "")
      .replace(/\([^()]*\)/g, "")
      .replace(/^( *(?:[\p{L}%°]+|\p{Sc})) *\/[^]*$/u, "$1")
      .replace(/([a-df-z])[23](?!\d)/gi, "$1"),
  );

export const readNumber = (source: string): NumberReading => {
  const text = source.replaceAll("&nbsp;", " ").replace(/\s/g, " ").trim();
  if (PLAIN_NUMBER.test(text) && !POINT_OR_THOUSANDS.test(text)) {
    return { kind: "number", value: Number(text), whole: true, mark: /\.\d/.test(text) ? "point" : undefined };
  }
  const parts = CELL.exec(text);
  if (!parts) return TEXT;
  const [, before, currency, after, run, tail] = parts;
  if (before && after) return UNREADABLE;
  // The run ends with its last digit; a trailing separator belongs to what follows.
  let end = run!.length;
  while (!/\d/.test(run![end - 1]!)) end--;
  const rest = run!.slice(end) + tail!;
  if (!isUnitOrRemark(rest)) return UNREADABLE;
  const whole = !currency && rest === "";
  const sign = before || after ? ((before || after) === "+" ? 1 : -1) : 1;
  const digits = run!
    .slice(0, end)
    .replace(/^[.,]/, "0$&")
    .replace(SPACED_THOUSANDS, (thousands) => thousands.replace(/[ '’]/g, ""));
  if (/^\d+$/.test(digits)) return { kind: "number", value: sign * Number(digits), whole };
  const comma = readAs(digits, "de-DE");
  const point = readAs(digits, "en-US");
  if (comma !== null && point !== null) return { kind: "either", point: sign * point, comma: sign * comma, whole };
  if (comma !== null) return { kind: "number", value: sign * comma, whole, mark: "comma" };
  if (point !== null) return { kind: "number", value: sign * point, whole, mark: "point" };
  return UNREADABLE;
};

const DATE = /^(?:\d{4}-\d{2}-\d{2}(?!\d)|\d{1,2}([./])\d{1,2}\1(?:\d{4}|\d{2})?(?!\d))/;

/** A date or an ordinal such as `2. Halbjahr`: it names a row and is no amount in it. */
export const isRowLabel = (source: string): boolean => {
  const text = source.trim();
  return DATE.test(text) || /^\d{1,2}\. *\p{L}/u.test(text);
};

type TableMarks = { columns: Map<number, ReadonlySet<DecimalMark>>; table?: ReadonlySet<DecimalMark> };
// One entry per parsed table, so a long column of `1.234` is not searched again for every cell.
const marksOf = new WeakMap<readonly (readonly string[])[], TableMarks>();

const columnMarks = (rows: readonly (readonly string[])[], column: number, known: TableMarks): ReadonlySet<DecimalMark> => {
  const cached = known.columns.get(column);
  if (cached) return cached;
  const marks = new Set<DecimalMark>();
  for (const row of rows) {
    const cell = row[column] ?? "";
    // A formula writes its own numbers with a point, whatever the table does.
    if (cell.startsWith("=") || !/[.,]\d/.test(cell)) continue;
    const reading = readNumber(cell);
    if (reading.kind === "number" && reading.mark) marks.add(reading.mark);
  }
  known.columns.set(column, marks);
  return marks;
};

/**
 * How `1.234` and `1,234` in this column are meant: as the other numbers of the column are written, or else those of the
 * rest of the table. `both` when they disagree, undefined when no number shows it.
 */
export const decimalMarkFor = (rows: readonly (readonly string[])[], column: number): DecimalMark | "both" | undefined => {
  let known = marksOf.get(rows);
  if (!known) {
    known = { columns: new Map() };
    marksOf.set(rows, known);
  }
  let marks = columnMarks(rows, column, known);
  if (marks.size === 0) {
    if (!known.table) {
      const all = new Set<DecimalMark>();
      const width = rows.reduce((widest, row) => Math.max(widest, row.length), 0);
      for (let index = 0; index < width; index++) for (const mark of columnMarks(rows, index, known)) all.add(mark);
      known.table = all;
    }
    marks = known.table;
  }
  return marks.size > 1 ? "both" : marks.values().next().value;
};
