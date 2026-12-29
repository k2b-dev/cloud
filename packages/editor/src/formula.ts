/**
 * Markdown table formula language — the evaluator. `formula-syntax.ts` reads
 * the formulas, `formula-references.ts` moves their addresses.
 *
 * Used by both the `marked` extension (server-side render) and the
 * notebooks CodeMirror table widget (client-side preview). Keep these
 * files free of DOM and Bun APIs so both runtimes can import them as-is.
 *
 * Public API:
 *
 *   evaluateFormula(source: string, ctx: EvalContext): EvalResult
 *
 * `source` is a cell value starting with `=` (the leading `=` is
 * stripped before parsing). `ctx` describes the surrounding table
 * and the cell's position. Result is `{ kind: "ok", value }` or
 * `{ kind: "error", code, message, suggestion? }` — the renderer
 * decides how to display each.
 *
 * See `formula.test.ts` for the full behaviour surface.
 */

import {
  type AST,
  type BinOp,
  columnLetters,
  GONE,
  meaningOf,
  type NameNode,
  type ParsedFormula,
  parseFormula,
  type ReferenceNode,
  type SyntaxError,
  titleColumns,
  writeAddress,
} from "./formula-syntax";
import { type DecimalMark, decimalMarkFor, isRowLabel, PLAIN_NUMBER, POINT_OR_THOUSANDS, readNumber } from "./table-number";

export { textOfHtml } from "./html-text";

// =============================================================================
// Public types
// =============================================================================

export type EvalContext = {
  /** Header row (column names). */
  headers: string[];
  /** Body rows. Each row's length should match `headers.length`. Pass a new
   *  array when a cell changes: how the table writes decimals and what its
   *  formulas result in is worked out once per array. */
  rows: string[][];
  /** Index of the row the formula is currently being evaluated for. */
  currentRow: number;
  /** Index of the column the formula is currently being evaluated for. */
  currentCol: number;
  /** The language in which the page shows calculated numbers: `&` and JOIN write them the same way. Without one the page
   *  shows a decimal point. */
  locale?: string;
  /** What the page shows for a typed text: `**Oak**` as "Oak", a link as its words. `&` and JOIN write that. A title is
   *  drawn differently from a cell. Pass one function per table; without it a cell shows what is typed. */
  showCell?: (typed: string, isTitle: boolean) => string;
};

export type EvalValue = number | string | boolean;

export type ErrorCode =
  | "PARSE_ERROR"
  | "UNKNOWN_FUNCTION"
  | "UNKNOWN_COLUMN"
  | "WRONG_ARG_COUNT"
  | "NON_NUMERIC"
  | "DIV_BY_ZERO"
  | "TYPE_ERROR"
  | "CIRCULAR_REF"
  /** A range or a whole column where one value is expected. */
  | "NEEDS_FUNCTION"
  /** A range that contains the cell of its own formula. */
  | "OWN_CELL"
  | "OUT_OF_TABLE"
  /** The cell behind an address was deleted; the formula shows `#REF!`. */
  | "REF_GONE"
  /** Two ranges that are read side by side have different sizes. */
  | "SIZE_MISMATCH"
  | "NOT_FOUND"
  /** LOOKUP has no value to look for. */
  | "EMPTY_SEARCH"
  /** Nothing stands behind the comparison sign of a condition. */
  | "EMPTY_LIMIT"
  /** A condition starts with a sign that does not exist, such as `=>`. */
  | "UNKNOWN_SIGN"
  | "NOT_A_DATE"
  | "EMPTY_DATE"
  | "TOO_LONG"
  | "TOO_DEEP"
  | "RANGE_TOO_LARGE"
  | "RESULT_TOO_LONG"
  | "TOO_COMPLEX";

export type EvalError = {
  kind: "error";
  code: ErrorCode;
  message: string;
  /** A close-by valid name for typo errors — surface in the UI hover. */
  suggestion?: string;
  /** The text a `NON_NUMERIC` error could not read as one certain number. */
  unread?: UnreadNumber;
};

export type UnreadNumber = {
  /** The cell's text, shortened when it is long. */
  text: string;
  /** Column name and 1-based body row; missing for text a formula wrote. */
  column?: string;
  row?: number;
  /** The two values of `1.234` or `1,234` when nothing in the table decides. */
  either?: [thousands: number, decimal: number];
};

export type EvalResult = { kind: "ok"; value: EvalValue } | EvalError;

export type ProgressValue = {
  ratio: number;
  label: string;
};

const ok = (value: EvalValue): EvalResult => ({ kind: "ok", value });
const err = (code: ErrorCode, message: string, suggestion?: string): EvalError => ({ kind: "error", code, message, suggestion });

/** Decimals of a calculated number in its cell. */
const SHOWN_DECIMALS = 6;

const PROGRESS_VALUE_RE = /^__progress:([^:]+):(.+)__$/;

const clampProgress = (ratio: number): number => Math.max(0, Math.min(1, ratio));

export const createProgressValue = (ratio: number, label: string): string =>
  `__progress:${clampProgress(ratio)}:${encodeURIComponent(label)}__`;

export const parseProgressValue = (value: EvalValue): ProgressValue | null => {
  if (typeof value !== "string") return null;
  const match = value.match(PROGRESS_VALUE_RE);
  if (!match) return null;
  const ratio = Number.parseFloat(match[1]!);
  if (Number.isNaN(ratio)) return null;
  try {
    return { ratio: clampProgress(ratio), label: decodeURIComponent(match[2]!) };
  } catch {
    // Somebody typed a text that only looks like a progress value.
    return null;
  }
};

// =============================================================================
// Did-you-mean — Levenshtein-distance suggestion
// =============================================================================

const levenshtein = (a: string, b: string): number => {
  const al = a.length;
  const bl = b.length;
  if (al === 0) return bl;
  if (bl === 0) return al;
  const prev = new Array<number>(bl + 1);
  const curr = new Array<number>(bl + 1);
  for (let j = 0; j <= bl; j++) prev[j] = j;
  for (let i = 1; i <= al; i++) {
    curr[0] = i;
    for (let j = 1; j <= bl; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    for (let j = 0; j <= bl; j++) prev[j] = curr[j]!;
  }
  return prev[bl]!;
};

const findClosest = (target: string, options: string[], maxDistance = 2): string | undefined => {
  let best: string | undefined;
  let bestD = maxDistance + 1;
  const t = target.toLowerCase();
  if (t.length > 200) return undefined;
  for (const opt of options) {
    if (Math.abs(opt.length - t.length) > maxDistance) continue;
    const d = levenshtein(t, opt.toLowerCase());
    if (d < bestD) {
      bestD = d;
      best = opt;
    }
  }
  return best;
};

// =============================================================================
// Evaluator
// =============================================================================

/** How the numbers in a text are written. `both`: with a comma and with a point, so `1.234` can mean two numbers. */
type Mark = DecimalMark | "both";

/** A value on its way through a formula: what it is, what its cell shows, and how a number in it is written. */
type Value = {
  kind: "ok";
  value: EvalValue;
  /** The text is what a table cell or a title holds, so its number is read as its column writes numbers. The header has
   *  row -1. */
  cell?: Cell & { rows: string[][] };
  /** A number that somebody typed. */
  exact?: true;
  /** What stands in the typed cell that this value was just read from. The result of a formula is no typed cell. */
  typed?: string;
  /** What the page shows for `typed`, once it is known. */
  shown?: string;
  /** How a formula wrote the numbers in this text. A text that is `quoted` in the formula was typed to be compared with
   *  cells, so a condition reads it as those cells write; everywhere else it follows the rule for text without a cell. */
  written?: Mark | "quoted";
  /** The parts of a condition such as `">" & C2`: the limit is the value of C2, not the text that stands for it. */
  condition?: Condition;
  reading?: Resolved;
  instant?: number | null;
};
type Condition = { sign?: string; limit: Value };
type Evaluated = Value | EvalError;

/** The public result carries no position. */
const publicResult = (result: Evaluated): EvalResult => (result.kind === "ok" ? ok(result.value) : result);

const toString = (v: EvalValue): string => {
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "true" : "false";
  return String(v);
};

type Resolved =
  | { kind: "text" }
  | { kind: "unreadable" }
  | { kind: "number"; value: number; whole: boolean }
  | { kind: "either"; point: number; comma: number; whole: boolean };

/**
 * The number in a value. `1.234` and `1,234` follow the other numbers of
 * their column, then of the table. Without such a number the point is a
 * decimal point, as formulas themselves write it, and the comma stays open.
 */
const resolve = (v: Value): Resolved => {
  // A cell is read by many formulas; its number is worked out once.
  v.reading ??= readValue(v);
  return v.reading;
};

const readValue = (v: Value): Resolved => {
  if (typeof v.value === "number") return Number.isNaN(v.value) ? { kind: "text" } : { kind: "number", value: v.value, whole: true };
  if (typeof v.value === "boolean") return { kind: "number", value: v.value ? 1 : 0, whole: true };
  const reading = readNumber(v.value);
  if (reading.kind !== "either") return reading;
  const written = v.written === "quoted" ? undefined : v.written;
  const mark = written ?? (v.cell ? decimalMarkFor(v.cell.rows, v.cell.col) : undefined);
  if (mark === "both" || (mark === undefined && v.value.includes(","))) return reading;
  return { kind: "number", value: mark === "comma" ? reading.comma : reading.point, whole: reading.whole };
};

const shortened = (text: string): string => {
  const characters = [...text.slice(0, 200)];
  return characters.length > 40 ? `${characters.slice(0, 39).join("")}…` : text;
};

const unreadError = (v: Value, ctx: EvalContext, reading: Resolved): EvalError => {
  const text = shortened(toString(v.value).trim());
  // The header has no row below it to name, and its text is the title itself.
  const place = v.cell && v.cell.row >= 0 ? { column: ctx.headers[v.cell.col] ?? `col ${v.cell.col + 1}`, row: v.cell.row + 1 } : {};
  const where = place.row ? ` in column "${place.column}", row ${place.row},` : "";
  if (reading.kind === "either") {
    const [low, high] = [reading.point, reading.comma].sort((a, b) => Math.abs(a) - Math.abs(b)) as [number, number];
    return {
      ...err("NON_NUMERIC", `"${text}"${where} can mean ${high} or ${low}`),
      unread: { text, ...place, either: [high, low] },
    };
  }
  return { ...err("NON_NUMERIC", `"${text}"${where} is not one number`), unread: { text, ...place } };
};

/** The number in a value, null for text without one. A number that cannot
 *  be read for certain is an error that names its cell, never a guess. */
const numberOf = (v: Value, ctx: EvalContext): number | null | EvalError => {
  const reading = resolve(v);
  if (reading.kind === "text") return null;
  return reading.kind === "number" ? reading.value : unreadError(v, ctx, reading);
};

/**
 * A number without the rest that binary calculation leaves: 1.1 * 3 is 3.3000000000000003, and 100.2 - 100 is
 * 0.20000000000000284. A calculated number counts as its cell shows it, with six decimals; a typed one keeps them all.
 */
const withoutRest = (n: number, v: Value, decimals = SHOWN_DECIMALS): number => {
  if (Number.isInteger(n) || !Number.isFinite(n)) return n;
  const rounded = Number(n.toPrecision(15));
  return v.exact || typeof v.value === "string" ? rounded : Number(rounded.toFixed(decimals));
};

const isTruthy = (v: Value): boolean => {
  const reading = resolve(v);
  if (reading.kind === "number" && reading.whole) return reading.value !== 0;
  return toString(v.value).length > 0 && !(typeof v.value === "number");
};

/** An ISO date or timestamp: `2026-10-12`, `2026-10-12 09:30`,
 *  `2026-10-12T09:30:00.250Z`, or with an offset such as `+02:00`. */
const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?(Z|[+-]\d{2}:?\d{2})?)?$/i;

/** An ISO date without a time, such as `2026-10-12`. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The instant an ISO date or timestamp names, or null for anything else,
 * including impossible dates such as `2026-02-30` and offsets such as
 * `+00:60`. Text without an offset is local time, like the values TODAY()
 * and NOW() return.
 */
const toDateTime = (v: EvalValue): number | null => {
  if (typeof v !== "string") return null;
  const match = ISO_DATE_TIME.exec(v.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4] ?? 0);
  const minute = Number(match[5] ?? 0);
  const second = Number(match[6] ?? 0);
  const ms = Number((match[7] ?? "").padEnd(3, "0"));
  const zone = match[8];
  if (hour > 23 || minute > 59 || second > 59) return null;
  const utc = new Date(0);
  utc.setUTCFullYear(year, month - 1, day);
  if (utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day) return null;
  if (zone) {
    utc.setUTCHours(hour, minute, second, ms);
    if (zone.toUpperCase() === "Z") return utc.getTime();
    const sign = zone.startsWith("-") ? -1 : 1;
    const digits = zone.slice(1).replace(":", "");
    const offsetHours = Number(digits.slice(0, 2));
    const offsetMinutes = Number(digits.slice(2));
    if (offsetHours > 23 || offsetMinutes > 59) return null;
    return utc.getTime() - sign * (offsetHours * 60 + offsetMinutes) * 60_000;
  }
  const local = new Date(0);
  local.setFullYear(year, month - 1, day);
  local.setHours(hour, minute, second, ms);
  return local.getTime();
};

/** The instant of a value. Of a cell that many formulas read only "no date" is kept: an instant follows the time zone. */
const instantOf = (v: Value): number | null => {
  if (v.instant !== undefined) return v.instant;
  const instant = toDateTime(v.value);
  if (instant === null) v.instant = null;
  return instant;
};

/**
 * Equality for `==`, `!=`, COUNTIF, and SUMIF: dates by instant; numbers,
 * also `5 €` against 5, by value; everything else, such as `1.2.3` or
 * `3 apples`, by its exact text.
 */
const isEqual = (l: Value, r: Value, ctx: EvalContext): boolean | EvalError => {
  const sameText = toString(l.value) === toString(r.value);
  if (sameText) return true;
  const ld = instantOf(l);
  const rd = instantOf(r);
  if (ld !== null && rd !== null) return ld === rd;
  if (ld !== null || rd !== null) return false;
  const ln = resolve(l);
  const rn = resolve(r);
  if (ln.kind === "text" || ln.kind === "unreadable" || rn.kind === "text" || rn.kind === "unreadable") return false;
  if (!ln.whole && !rn.whole) return false;
  const values = (n: typeof ln) => (n.kind === "number" ? [n.value] : [n.point, n.comma]);
  const equal = values(ln).some((value) => values(rn).includes(value));
  if (!equal || (ln.kind === "number" && rn.kind === "number")) return equal;
  return ln.kind === "either" ? unreadError(l, ctx, ln) : unreadError(r, ctx, rn);
};

const isCurrentFormulaCell = (row: number, col: number, ctx: EvalContext): boolean =>
  row === ctx.currentRow && col === ctx.currentCol && (ctx.rows[row]?.[col] ?? "").startsWith("=");

// =============================================================================
// Limits — a formula may come from a stranger
// =============================================================================

/** Cells of one range. */
export const MAX_RANGE_CELLS = 50_000;
/** Cells that all formulas of a table read together, counted before anything is calculated. */
export const MAX_TABLE_READS = 20_000_000;
/** Cells read while following formulas that refer to each other in a circle. */
export const MAX_CIRCLE_READS = 500_000;
const MAX_CIRCLE_DEPTH = 200;
/** Characters of one text that a formula builds, as in other spreadsheets. */
export const MAX_RESULT_LENGTH = 32_767;
/** Characters of all texts that the formulas of a table build. */
const MAX_TABLE_TEXT = 5_000_000;

class TooComplex extends Error {}

/** Problems that a sum over many cells must not skip silently, unlike other cells whose own formula fails. */
const LOUD: ReadonlySet<ErrorCode> = new Set(["OWN_CELL", "TOO_LONG", "TOO_DEEP", "RANGE_TOO_LARGE", "RESULT_TOO_LONG", "TOO_COMPLEX"]);

// =============================================================================
// One table
// =============================================================================

type Cell = { row: number; col: number };
/** The cells between two corners, both included; rows count from the header, which is 0. */
type Area = { top: number; bottom: number; left: number; right: number };
const areaSize = (area: Area): number => Math.max(0, area.bottom - area.top + 1) * (area.right - area.left + 1);

const tooComplex = (cell: Cell): EvalError =>
  err("TOO_COMPLEX", `The formula in "${columnLetters(cell.col)}${cell.row + 2}" has too much to calculate`);

/**
 * The results of one table. Each cell is calculated once, after the cells it reads, so neither a long chain of
 * formulas nor one that reads its neighbor twice takes long. Only formulas that refer to each other in a circle are
 * followed cell by cell; there a result depends on where the reading started.
 */
class TableResults {
  private readonly titles: ReadonlyMap<string, number>;
  private readonly width: number;
  private readonly parsed = new Map<string, ParsedFormula | SyntaxError>();
  private readonly plain = new Map<number, Value>();
  /** The table with its header as the first row: what decides how a number in a title is meant. */
  private withHeader?: string[][];
  private readonly settled = new Map<number, Evaluated>();
  private readonly settledColumns = new Set<number>();
  /** Cells whose result depends on where the reading starts. */
  private readonly circular = new Set<number>();
  /** Set while a circle is followed. */
  private follow?: (key: number) => Evaluated;
  private text = 0;
  private limited?: ReadonlySet<number>;
  private formulaRows?: number[][];
  private readonly unknown = new Map<string, EvalError>();

  constructor(
    readonly headers: string[],
    readonly rows: string[][],
    readonly locale: EvalContext["locale"],
    readonly showCell: EvalContext["showCell"],
  ) {
    this.titles = titleColumns(headers);
    this.width = rows.reduce((width, row) => Math.max(width, row.length), Math.max(1, headers.length));
  }

  private key(row: number, col: number): number {
    return row * this.width + col;
  }

  private cellOf(key: number): Cell {
    return { row: Math.floor(key / this.width), col: key % this.width };
  }

  parse(source: string): ParsedFormula | SyntaxError {
    let parsed = this.parsed.get(source);
    if (!parsed) {
      parsed = parseFormula(source);
      this.parsed.set(source, parsed);
    }
    return parsed;
  }

  meaning(node: NameNode) {
    return meaningOf(node, this.titles, this.headers.length);
  }

  /** The result of the cell, as another formula reads it. The title of a column has row -1 and is never a formula. */
  cell(row: number, col: number): Evaluated {
    const text = (row < 0 ? this.headers[col] : this.rows[row]?.[col]) ?? "";
    const key = this.key(row, col);
    if (row < 0 || !text.startsWith("=")) {
      let value = this.plain.get(key);
      if (!value) {
        value = this.typed(text, row, col);
        this.plain.set(key, value);
      }
      return value;
    }
    const known = this.settled.get(key);
    if (known) return known;
    if (this.follow) return this.follow(key);
    this.settle(key);
    return this.settled.get(key)!;
  }

  /** The result of a formula that stands in the cell. */
  formula(source: string, row: number, col: number): Evaluated {
    const parsed = this.parse(source);
    if (parsed.kind === "error") return parsed;
    const key = this.key(row, col);
    if (this.rows[row]?.[col] === source) {
      const result = this.cell(row, col);
      if (!this.circular.has(key)) return result;
    } else {
      for (const node of this.nodesOf(parsed, row, col)) this.settle(node);
    }
    // A formula beside the table, such as one that is being typed, does not use up the texts of the table.
    const { text } = this;
    try {
      return this.run(parsed, row, col);
    } catch (error) {
      if (error instanceof RangeError) return tooComplex({ row, col });
      throw error;
    } finally {
      this.text = text;
    }
  }

  /** A typed cell becomes a number only when its whole text is one as
   *  formulas write it; anything else, such as `89,40` or the ISO date
   *  `2026-10-12` that DATEDIFF needs intact, stays text. Calculations read
   *  the number in that text. */
  private typed(cell: string, row: number, col: number): Value {
    const text = cell.trim();
    const rows = row < 0 ? this.gridWithHeader() : this.rows;
    const value: Value = { kind: "ok", value: cell, cell: { row, col, rows }, typed: cell };
    if (!PLAIN_NUMBER.test(text)) return value;
    // `1.234` stays text where the table writes thousands with a point.
    if (
      POINT_OR_THOUSANDS.test(text) &&
      decimalMarkFor(rows, col) !== undefined &&
      numberOf(value, this.contextOf(row, col)) !== Number(text)
    )
      return value;
    return { kind: "ok", value: Number(text), exact: true, typed: cell };
  }

  private gridWithHeader(): string[][] {
    this.withHeader ??= [this.headers, ...this.rows];
    return this.withHeader;
  }

  /** How a column writes decimals, for a list that begins with the header also as the header writes them. */
  markIn(column: number, header: boolean): Mark | undefined {
    return decimalMarkFor(header ? this.gridWithHeader() : this.rows, column);
  }

  private contextOf(row: number, col: number): EvalContext {
    return { headers: this.headers, rows: this.rows, currentRow: row, currentCol: col, locale: this.locale, showCell: this.showCell };
  }

  private run(parsed: ParsedFormula, row: number, col: number): Evaluated {
    if (this.overLimit().has(this.key(row, col))) return tooComplex({ row, col });
    const state: EvalState = { ctx: this.contextOf(row, col), table: this, evaluate: (node) => evaluateAst(node, state) };
    return asResult(state.evaluate(parsed.ast));
  }

  /** A text that a formula built, or an error when it or the texts of the whole table become too long. */
  built(value: string, state: EvalState): Evaluated {
    if (value.length > MAX_RESULT_LENGTH) return err("RESULT_TOO_LONG", `The text is longer than ${MAX_RESULT_LENGTH} characters`);
    this.text += value.length;
    return this.text > MAX_TABLE_TEXT ? tooComplex({ row: state.ctx.currentRow, col: state.ctx.currentCol }) : ok(value);
  }

  // -- What a formula reads ---------------------------------------------------

  /** The cells that a reference names in this table, or why it names none. */
  area(node: ReferenceNode, row: number): Area | EvalError {
    if (node.kind === "gone") return err("REF_GONE", `The cell behind "${GONE}" was deleted`);
    if (node.kind === "col") {
      const meaning = this.meaning(node);
      if (!meaning) return this.unknownColumn(node.name);
      if (meaning.kind === "cell") return this.single(meaning.row, meaning.column);
      const { column } = meaning;
      return node.list
        ? { top: 1, bottom: this.rows.length, left: column, right: column }
        : { top: row + 1, bottom: row + 1, left: column, right: column };
    }
    if (node.kind === "cell") return this.single(node.address.row, node.address.column);
    const [left, right] = [node.start.column, node.end.column].sort((a, b) => a - b) as [number, number];
    const [top, bottom] =
      node.start.row === undefined || node.end.row === undefined
        ? [1, this.rows.length]
        : ([node.start.row, node.end.row].sort((a, b) => a - b) as [number, number]);
    const area = { top, bottom, left, right };
    if (right >= this.headers.length || bottom > this.rows.length) return this.outside(this.nameOf(node));
    if (areaSize(area) > MAX_RANGE_CELLS) return err("RANGE_TOO_LARGE", `"${this.nameOf(node)}" has more than ${MAX_RANGE_CELLS} cells`);
    return area;
  }

  nameOf(node: ReferenceNode): string {
    if (node.kind === "col") return node.name;
    if (node.kind === "cell") return writeAddress(node.address);
    return node.kind === "gone" ? GONE : `${writeAddress(node.start)}:${writeAddress(node.end)}`;
  }

  private single(row: number, column: number): Area | EvalError {
    if (column >= this.headers.length || row > this.rows.length) return this.outside(writeAddress({ column, row }));
    return { top: row, bottom: row, left: column, right: column };
  }

  private outside(name: string): EvalError {
    const last = writeAddress({ column: this.headers.length - 1, row: this.rows.length });
    return err("OUT_OF_TABLE", `"${name}" is outside the table, which ends at ${last}`);
  }

  unknownColumn(name: string): EvalError {
    let error = this.unknown.get(name);
    if (!error) {
      const suggestion = findClosest(name, this.headers);
      error = err("UNKNOWN_COLUMN", `Unknown column "${name}"${suggestion ? ` — did you mean "${suggestion}"?` : ""}`, suggestion);
      this.unknown.set(name, error);
    }
    return error;
  }

  /** The value of a place that `area` returned: the title in the header row, or a cell. */
  at(row: number, col: number): Evaluated {
    return this.cell(row - 1, col);
  }

  // -- The order of calculation -----------------------------------------------

  private formulasIn(col: number): number[] {
    if (!this.formulaRows) {
      const all: number[][] = Array.from({ length: this.width }, () => []);
      for (const [row, cells] of this.rows.entries())
        for (const [col, cell] of cells.entries()) if (cell.startsWith("=")) all[col]!.push(row);
      this.formulaRows = all;
    }
    return this.formulaRows[col] ?? [];
  }

  private isWholeColumn(node: ReferenceNode): boolean {
    return node.kind === "range"
      ? node.start.row === undefined
      : node.kind === "col" && !!node.list && this.meaning(node)?.kind === "column";
  }

  /** Cells that a reference reads; the own row of ROWSUM counts separately. */
  private readsOf(parsed: ParsedFormula, row: number): number {
    let reads = readsRow(parsed) ? this.width : 0;
    for (const node of parsed.references) {
      const area = this.area(node, row);
      if (!("kind" in area)) reads += areaSize(area);
    }
    return reads;
  }

  /** The unsettled formulas a formula reads: cells as their keys, whole columns as -1 - column. */
  private *nodesOf(parsed: ParsedFormula, row: number, col: number): Generator<number> {
    const isOpen = (row: number, col: number) => (this.rows[row]?.[col] ?? "").startsWith("=") && !this.settled.has(this.key(row, col));
    for (const node of parsed.references) {
      const area = this.area(node, row);
      if ("kind" in area) continue;
      if (this.isWholeColumn(node)) {
        for (let column = area.left; column <= area.right; column++) if (!this.settledColumns.has(column)) yield -1 - column;
      } else if (area.top === area.bottom && area.left === area.right) {
        if (area.top > 0 && isOpen(area.top - 1, area.left)) yield this.key(area.top - 1, area.left);
      } else {
        for (let column = area.left; column <= area.right; column++)
          for (const formula of this.formulasIn(column))
            if (formula + 1 >= area.top && formula < area.bottom && !(formula === row && column === col) && isOpen(formula, column))
              yield this.key(formula, column);
      }
    }
    if (readsRow(parsed))
      for (let column = 0; column < this.width; column++) if (column !== col && isOpen(row, column)) yield this.key(row, column);
  }

  private *next(node: number): Generator<number> {
    if (node < 0) {
      for (const row of this.formulasIn(-1 - node)) {
        const key = this.key(row, -1 - node);
        if (!this.settled.has(key)) yield key;
      }
      return;
    }
    const { row, col } = this.cellOf(node);
    // Beyond the limit nothing is read, so there is nothing to calculate first either.
    if (this.overLimit().has(node)) return;
    const parsed = this.parse(this.rows[row]![col]!);
    if (parsed.kind === "formula") yield* this.nodesOf(parsed, row, col);
  }

  /** The formulas from which on, row by row, the table reads more cells than it may. */
  private overLimit(): ReadonlySet<number> {
    if (this.limited) return this.limited;
    const limited = new Set<number>();
    let reads = 0;
    for (const [row, cells] of this.rows.entries())
      for (const [col, cell] of cells.entries()) {
        if (!cell.startsWith("=")) continue;
        const parsed = this.parse(cell);
        if (parsed.kind === "formula") reads += this.readsOf(parsed, row);
        if (reads > MAX_TABLE_READS) limited.add(this.key(row, col));
      }
    this.limited = limited;
    return limited;
  }

  /** Tarjan's strongly connected components without recursion: what a formula reads is finished before the formula. */
  private settle(start: number): void {
    if (start < 0 ? this.settledColumns.has(-1 - start) : this.settled.has(start)) return;
    const order = new Map<number, number>();
    const low = new Map<number, number>();
    const open: number[] = [];
    const isOpen = new Set<number>();
    // The cells a formula reads are listed one by one: a long chain must not hold the lists of all its formulas at once.
    const work: { node: number; next: Generator<number>; readsItself: boolean }[] = [];
    const enter = (node: number) => {
      order.set(node, order.size);
      low.set(node, order.get(node)!);
      open.push(node);
      isOpen.add(node);
      work.push({ node, next: this.next(node), readsItself: false });
    };
    enter(start);
    while (work.length) {
      const top = work.at(-1)!;
      const step = top.next.next();
      if (!step.done) {
        const next = step.value;
        if (next === top.node) top.readsItself = true;
        if (!order.has(next)) enter(next);
        else if (isOpen.has(next)) low.set(top.node, Math.min(low.get(top.node)!, order.get(next)!));
        continue;
      }
      work.pop();
      const parent = work.at(-1);
      if (parent) low.set(parent.node, Math.min(low.get(parent.node)!, low.get(top.node)!));
      if (low.get(top.node) !== order.get(top.node)) continue;
      const group = open.splice(open.lastIndexOf(top.node));
      for (const node of group) isOpen.delete(node);
      const cells = group.filter((node) => node >= 0);
      if (group.length > 1 || top.readsItself) this.settleCircle(cells);
      else if (cells.length) this.settleCell(top.node);
      for (const node of group) if (node < 0) this.settledColumns.add(-1 - node);
    }
  }

  private settleCell(key: number): void {
    const { row, col } = this.cellOf(key);
    const parsed = this.parse(this.rows[row]![col]!);
    let result: Evaluated;
    try {
      result = parsed.kind === "error" ? parsed : this.run(parsed, row, col);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      result = tooComplex({ row, col });
    }
    this.settled.set(key, result);
  }

  /**
   * Follows the formulas of a circle from each of its cells until it comes back to a cell on its way, which is the
   * error that a sum over a column skips. What a cell results in depends only on the cells of the circle on the way to
   * it, so a small circle remembers each such way.
   */
  private settleCircle(cells: number[]): void {
    const way: number[] = [];
    const onWay = new Set<number>();
    const bits = new Map(cells.map((key, index) => [key, 2 ** index]));
    const known = cells.length <= 40 ? new Map<string, Evaluated>() : undefined;
    let mask = 0;
    let reads = 0;
    const outer = this.follow;
    const follow = (key: number): Evaluated => {
      const { row, col } = this.cellOf(key);
      if (onWay.has(key)) {
        const name = this.headers[col] ?? `col ${col}`;
        return err("CIRCULAR_REF", `Circular reference involving "${name}" at row ${row + 1}`);
      }
      const parsed = this.parse(this.rows[row]![col]!);
      if (parsed.kind === "error") return parsed;
      const state = `${key}:${mask + bits.get(key)!}`;
      const seen = known?.get(state);
      if (seen) return seen;
      reads += 1 + this.readsOf(parsed, row);
      if (reads > MAX_CIRCLE_READS || way.length >= MAX_CIRCLE_DEPTH) throw new TooComplex();
      way.push(key);
      onWay.add(key);
      mask += bits.get(key)!;
      const result = this.run(parsed, row, col);
      mask -= bits.get(key)!;
      onWay.delete(key);
      way.pop();
      known?.set(state, result);
      return result;
    };
    this.follow = follow;
    const results = new Map<number, Evaluated>();
    try {
      for (const key of cells) results.set(key, follow(key));
    } catch (error) {
      if (!(error instanceof TooComplex || error instanceof RangeError)) throw error;
      for (const key of cells) results.set(key, tooComplex(this.cellOf(key)));
    } finally {
      this.follow = outer;
    }
    for (const [key, result] of results) {
      this.settled.set(key, result);
      this.circular.add(key);
    }
  }
}

const readsRow = (parsed: ParsedFormula): boolean =>
  parsed.calls.has("ROWSUM") || parsed.calls.has("ROWAVG") || parsed.calls.has("ROWMEAN");

// One entry per table, so that every cell of it is calculated once.
const tables = new WeakMap<string[][], TableResults>();
const resultsOf = (ctx: EvalContext): TableResults => {
  let table = tables.get(ctx.rows);
  if (!table || table.headers !== ctx.headers || table.locale !== ctx.locale || table.showCell !== ctx.showCell) {
    table = new TableResults(ctx.headers, ctx.rows, ctx.locale, ctx.showCell);
    tables.set(ctx.rows, table);
  }
  return table;
};

export const evaluateTableCell = (row: number, col: number, ctx: EvalContext): EvalResult => publicResult(resultsOf(ctx).cell(row, col));

type EvalState = {
  ctx: EvalContext;
  table: TableResults;
  evaluate: (ast: AST) => Evaluated;
};

// -- Function implementations -------------------------------------------------

type FuncImpl = (args: AST[], state: EvalState) => Evaluated;

const argCountError = (name: string, expected: string, got: number): EvalError =>
  err("WRONG_ARG_COUNT", `${name} expects ${expected}, got ${got}`);

/** The number an argument holds, or the error to show in its place. */
const numberArg = (v: Value, state: EvalState, missing: string): number | EvalError =>
  numberOf(v, state.ctx) ?? err("NON_NUMERIC", missing);

// -- Text that a formula writes -------------------------------------------------

/** What the cell of a value shows: a typed cell as the page draws it, a calculated number rounded and with the decimal
 *  sign of the language, a progress bar as its label. */
const shownText = (v: Value, ctx: EvalContext): string => {
  if (v.shown !== undefined) return v.shown;
  if (v.typed === undefined) return formatValue(v.value, ctx.locale);
  v.shown = typeof v.value === "string" && ctx.showCell ? ctx.showCell(v.typed, !!v.cell && v.cell.row < 0) : v.typed;
  return v.shown;
};

const WITH_DECIMALS = /[.,]\d/;

/** How the numbers in the text of one part are written; undefined when it has none that could be misread. */
const markOf = (v: Value, text: string): Value["written"] => {
  if (!WITH_DECIMALS.test(text)) return undefined;
  if (v.written) return v.written;
  const column = v.cell && decimalMarkFor(v.cell.rows, v.cell.col);
  if (column) return column;
  // A calculated number is written in the language of the page, which shows in its text. Any other text without a mark
  // has a decimal point, and a comma that stays open.
  if (!text.includes(",")) return "point";
  return typeof v.value === "string" && !parseProgressValue(v.value) ? "both" : "comma";
};

const commonMark = (a: Value["written"], b: Value["written"]): Value["written"] => {
  if (a === undefined || a === "quoted") return b ?? a;
  return b === undefined || b === "quoted" || a === b ? a : "both";
};

/** Every spelling of the signs in a condition. A page draws `>=` as ≥, `<=` as ≤ and `!=` as ≠, and `&` writes them so. */
const SIGNS: Record<string, "=" | "<>" | "<" | "<=" | ">" | ">="> = {
  "=": "=",
  "==": "=",
  "<>": "<>",
  "!=": "<>",
  "≠": "<>",
  "<": "<",
  "<=": "<=",
  "≤": "<=",
  ">": ">",
  ">=": ">=",
  "≥": ">=",
};
const SIGN_PART = "(?:!=|[=<>≠≤≥])";
/** All signs in a row, so that `=>` is an unknown sign and not a search for the text `>`. */
const SIGN = `\\s*(${SIGN_PART}(?:\\s*${SIGN_PART})*)\\s*`;
/** `">=100"` or `"<>paid"`: a condition of SUMIFS and COUNTIFS that compares instead of looking for the text. */
const CONDITION = new RegExp(`^${SIGN}([^]*)$`);
const SIGN_ALONE = new RegExp(`^${SIGN}$`);
const STARTS_WITH_SIGN = new RegExp(`^${SIGN_PART}`);
const PART_OF_SIGN = /^[\s!=<>≠≤≥]*$/;

/** A page draws `<-5` as ←5, which would hide the sign. */
const ARROWS: Record<string, string> = { "←": "<-", "↔": "<->", "⇔": "<=>", "⇒": "=>" };
const DRAWN_ARROW = /^[←↔⇔⇒](?=[\p{Sc}.,]?\d)/u;

const typedCondition = (wanted: Value): Condition => {
  if (typeof wanted.value !== "string") return { limit: wanted };
  const isDrawn = wanted.typed === undefined && wanted.written !== "quoted";
  const compared = CONDITION.exec(isDrawn ? wanted.value.replace(DRAWN_ARROW, (arrow) => ARROWS[arrow]!) : wanted.value);
  if (!compared) return { limit: wanted };
  return { sign: compared[1], limit: { kind: "ok", value: compared[2]!, written: wanted.written, cell: wanted.cell } };
};

/** The condition that a text holds from its start, or undefined when it does not start with a sign. */
const signedCondition = (v: Value): Condition | undefined => {
  const condition = typedCondition(v);
  return condition.sign === undefined ? undefined : condition;
};

/** Finds the condition in a text while the text is put together. A sign and a value stay apart, so that `">" & C2`
 *  compares as in `B2 > C2`. */
const conditionInParts = () => {
  // The start of the text while it can still be a sign. The text itself is not read again for every part.
  let head: string | undefined = "";
  let condition: Condition | undefined;
  return {
    add: (part: Value, text: string): void => {
      const sign = head && SIGN_ALONE.exec(head)?.[1];
      // `"<" & "=5"` is one sign in two parts.
      if (sign && !(part.written === "quoted" && STARTS_WITH_SIGN.test(text))) condition = { sign, limit: part };
      else if (text !== "")
        condition = head === "" ? (part.condition ?? (part.typed === undefined ? undefined : signedCondition(part))) : undefined;
      if (head === undefined) return;
      head = PART_OF_SIGN.test(text) ? (head + text).replace(/\s+/g, " ") : undefined;
      if (head && head.length > 8) head = undefined;
    },
    found: () => condition,
  };
};

/** The texts that several cells show, one after the other. */
const joinedText = (parts: Iterable<Value>, state: EvalState): Evaluated => {
  let text = "";
  let written: Value["written"];
  const condition = conditionInParts();
  for (const part of parts) {
    const shown = shownText(part, state.ctx);
    written = commonMark(written, markOf(part, shown));
    condition.add(part, shown);
    text += shown;
    if (text.length > MAX_RESULT_LENGTH) break;
  }
  const result = state.table.built(text, state);
  return result.kind === "ok" ? { ...result, written, condition: condition.found() } : result;
};

/** The mark of a text in which characters were replaced. Without the sign of its decimals, or with a new comma or point,
 *  it follows the rule for text that a formula builds. */
const markAfterReplacing = (written: Value["written"], search: string, replacement: string): Value["written"] => {
  const decimals = written === "comma" ? /,/ : written === "point" ? /\./ : /[.,]/;
  return decimals.test(search) || /[.,]/.test(replacement) ? undefined : written;
};

/** What a formula hands on to the cell it stands in. The cell shows the result, no longer the typed cell that the value
 *  came from. */
const asResult = (result: Evaluated): Evaluated => {
  if (result.kind === "error" || (result.typed === undefined && result.written !== "quoted")) return result;
  const { typed: _typed, shown: _shown, written, condition, ...value } = result;
  if (written !== "quoted") return { ...value, written, condition };
  const compared = condition ?? signedCondition(result);
  return compared ? { ...value, condition: compared } : value;
};

const isReference = (node: AST): node is ReferenceNode =>
  node.kind === "col" || node.kind === "cell" || node.kind === "range" || node.kind === "gone";

/** The cells of an argument one after another, row by row. `at` returns null for the own cell of the formula. */
type List = {
  size: number;
  at: (index: number) => Evaluated | null;
  isOwn: (index: number) => boolean;
  /** How the numbers of its columns are written. */
  mark: () => Mark | undefined;
  /** Written as an address: a circle is an error then, where a title skips it as it always did. */
  addressed: boolean;
};

/** The largest part of a range above, below, left or right of a cell in it. */
const rangeWithout = (area: Area, row: number, col: number): string | undefined => {
  const parts = [
    { ...area, bottom: row - 1 },
    { ...area, top: row + 1 },
    { ...area, right: col - 1 },
    { ...area, left: col + 1 },
  ].filter((part) => part.top <= part.bottom && part.left <= part.right);
  const [best] = parts.sort((a, b) => areaSize(b) - areaSize(a));
  return best && `${writeAddress({ column: best.left, row: best.top })}:${writeAddress({ column: best.right, row: best.bottom })}`;
};

const listOf = (arg: AST, state: EvalState): List | EvalError => {
  if (!isReference(arg)) return err("TYPE_ERROR", `Expected a column name, got ${arg.kind === "num" ? "number" : "value"}`);
  const { ctx, table } = state;
  const area = table.area(arg, ctx.currentRow);
  if ("kind" in area) return area;
  const own = { row: ctx.currentRow + 1, col: ctx.currentCol };
  if (
    arg.kind === "range" &&
    arg.start.row !== undefined &&
    own.row >= area.top &&
    own.row <= area.bottom &&
    own.col >= area.left &&
    own.col <= area.right
  ) {
    const suggestion = rangeWithout(area, own.row, own.col);
    return err("OWN_CELL", `"${table.nameOf(arg)}" contains the cell of the formula itself`, suggestion);
  }
  const width = area.right - area.left + 1;
  const meaning = arg.kind === "col" ? table.meaning(arg) : undefined;
  const whole = meaning ? meaning.kind === "column" : arg.kind === "range";
  const rowOf = (index: number) => area.top + Math.floor(index / width);
  const colOf = (index: number) => area.left + (index % width);
  const isOwn = (index: number) => whole && isCurrentFormulaCell(rowOf(index) - 1, colOf(index), ctx);
  return {
    size: areaSize(area),
    addressed: !(meaning?.kind === "column" && meaning.title),
    isOwn,
    mark: () => {
      let mark: Mark | undefined;
      for (let column = area.left; column <= area.right; column++) {
        const own = table.markIn(column, area.top === 0);
        if (mark && own && mark !== own) return "both";
        mark ??= own;
      }
      return mark;
    },
    at: (index) => (isOwn(index) ? null : table.at(rowOf(index), colOf(index))),
  };
};

/** Whether the error of one cell is the result of a formula that reads many
 *  cells. A cell whose own formula fails is skipped, so a sum over a partially
 *  broken column still produces a meaningful number. A number that could not
 *  be read is no such gap, and neither is a limit, a range with its own cell or
 *  a circle of addresses. */
const isShown = (error: EvalError, list: List): boolean =>
  !!error.unread || LOUD.has(error.code) || (list.addressed && error.code === "CIRCULAR_REF");

/** Every value of a column or a range. */
const collectColumnValues = (arg: AST, state: EvalState): { values: Value[] } | EvalError => {
  const list = listOf(arg, state);
  if ("kind" in list) return list;
  const values: Value[] = [];
  for (let index = 0; index < list.size; index++) {
    const result = list.at(index);
    if (!result) continue;
    if (result.kind === "ok") values.push(result);
    else if (isShown(result, list)) return result;
  }
  return { values };
};

/** Read every value as a number, dropping empties and text. */
const numericValues = (values: Value[], ctx: EvalContext): number[] | EvalError => {
  const out: number[] = [];
  for (const v of values) {
    const n = numberOf(v, ctx);
    if (n === null) continue;
    if (typeof n !== "number") return n;
    out.push(n);
  }
  return out;
};

const aggregateColumn = (name: string, args: AST[], state: EvalState, fn: (nums: number[]) => number): Evaluated => {
  if (args.length !== 1) return argCountError(name, "1 argument (column name)", args.length);
  const col = collectColumnValues(args[0]!, state);
  if ("kind" in col) return col;
  const nums = numericValues(col.values, state.ctx);
  return Array.isArray(nums) ? ok(fn(nums)) : nums;
};

/** The numbers in the current row besides the formula's own cell. Text, dates,
 *  and ordinals such as `2. Halbjahr` label the row and are left out. */
const rowNumbers = (state: EvalState): number[] | EvalError => {
  const { currentRow, currentCol } = state.ctx;
  const values: Value[] = [];
  for (let i = 0; i < (state.ctx.rows[currentRow] ?? []).length; i++) {
    if (i === currentCol) continue;
    const result = state.table.cell(currentRow, i);
    if (result.kind === "ok") {
      if (typeof result.value !== "string" || !isRowLabel(result.value)) values.push(result);
    } else if (result.unread || LOUD.has(result.code)) return result;
  }
  return numericValues(values, state.ctx);
};

const sizeMismatch = (name: string): EvalError => err("SIZE_MISMATCH", `${name}: the columns or ranges have different sizes`);

/** The number to add for a cell of the summed column; text, a failed cell and the own cell add nothing. */
const summand = (sums: List, index: number, state: EvalState): number | EvalError => {
  const result = sums.at(index);
  if (!result) return 0;
  if (result.kind !== "ok") return isShown(result, sums) ? result : 0;
  return numberOf(result, state.ctx) ?? 0;
};

/** A value that cells are compared with. A number that is quoted in the formula is written as those cells write theirs. */
const comparedWith = (v: Value, cells: List): Value => {
  const { reading: _reading, ...limit } = v;
  if (v.written === "quoted") limit.written = cells.mark();
  // Read once, before it meets the cells of a column.
  limit.instant = instantOf(limit);
  return limit;
};

const conditionOf = (name: string, wanted: Value, cells: List, state: EvalState): ((cell: Value) => boolean | EvalError) | EvalError => {
  const { ctx } = state;
  const { sign: spelled, limit: value } = wanted.condition ?? typedCondition(wanted);
  const sign = spelled === undefined ? "=" : SIGNS[spelled];
  if (!sign) return err("UNKNOWN_SIGN", `${name}: "${shortened(spelled!)}" is not a comparison sign`);
  const limit = comparedWith(value, cells);
  if (sign === "=" || sign === "<>")
    return (cell) => {
      const equal = isEqual(cell, limit, ctx);
      return typeof equal === "boolean" ? equal === (sign !== "<>") : equal;
    };
  if (toString(limit.value).trim() === "") return err("EMPTY_LIMIT", `${name}: the value after "${sign}" is empty`);
  if (limit.instant === null) {
    const n = numberArg(limit, state, `${name}: the value after ${sign} is neither a number nor a date`);
    if (typeof n !== "number") return n;
  }
  return (cell) => {
    const pair = orderedPair(cell, limit, ctx);
    if (pair === null) return false;
    if (!Array.isArray(pair)) return pair;
    const [a, b] = pair;
    return sign === ">" ? a > b : sign === ">=" ? a >= b : sign === "<" ? a < b : a <= b;
  };
};

/** Which rows meet every pair of column and condition. */
const matchingRows = (name: string, args: AST[], sums: List | undefined, state: EvalState): boolean[] | EvalError => {
  let rows: boolean[] | undefined = sums && Array.from({ length: sums.size }, (_, index) => !sums.isOwn(index));
  for (let pair = 0; pair < args.length; pair += 2) {
    const cells = listOf(args[pair]!, state);
    if ("kind" in cells) return cells;
    rows ??= new Array<boolean>(cells.size).fill(true);
    if (cells.size !== rows.length) return sizeMismatch(name);
    const wanted = state.evaluate(args[pair + 1]!);
    if (wanted.kind === "error") return wanted;
    const meets = conditionOf(name, wanted, cells, state);
    if (typeof meets !== "function") return meets;
    for (let index = 0; index < cells.size; index++) {
      if (!rows[index]) continue;
      const cell = cells.at(index);
      if (cell?.kind === "error" && isShown(cell, cells)) return cell;
      const met = cell?.kind === "ok" && meets(cell);
      if (typeof met !== "boolean") return met;
      rows[index] = met;
    }
  }
  return rows ?? [];
};

/** Decimals of the amounts that RANK tells apart: a price and a quantity with four decimals each have eight. */
const RANKED_DECIMALS = 8;

/** Whether two amounts are one: 1.1 * 3 and a typed 3.3, or 100.2 - 100 and 0.2. */
const isSameAmount = (a: number, av: Value, b: number, bv: Value): boolean => {
  // Most numbers of a long column are far apart, and writing them out takes time.
  if (Math.abs(a - b) > 1e-7 + Math.abs(a) * 1e-13) return false;
  if (withoutRest(a, av, RANKED_DECIMALS) === withoutRest(b, bv, RANKED_DECIMALS)) return true;
  return !(Number.isInteger(a) && Number.isInteger(b)) && a.toPrecision(15) === b.toPrecision(15);
};

/** ROUNDUP goes away from zero and ROUNDDOWN towards it, as in other spreadsheets. */
const roundTo = (name: string, args: AST[], state: EvalState, away: boolean): Evaluated => {
  if (args.length !== 1 && args.length !== 2) return argCountError(name, "1 or 2 arguments (number, digits?)", args.length);
  const v = state.evaluate(args[0]!);
  if (v.kind === "error") return v;
  const n = numberArg(v, state, `${name}: first argument is not a number`);
  if (typeof n !== "number") return n;
  let digits = 0;
  if (args[1]) {
    const d = state.evaluate(args[1]);
    if (d.kind === "error") return d;
    const read = numberArg(d, state, `${name}: digits argument is not a number`);
    if (typeof read !== "number") return read;
    digits = Math.max(-300, Math.min(300, Math.floor(withoutRest(read, d))));
  }
  // The decimals behind the last digit decide, so three of them stay also when a cell does not show them.
  const exact = withoutRest(n, v, Math.min(100, Math.max(SHOWN_DECIMALS, digits + 3)));
  const factor = 10 ** Math.abs(digits);
  const scaled = digits < 0 ? Math.abs(exact) / factor : Math.abs(exact) * factor;
  if (!Number.isFinite(scaled)) return ok(n);
  // 1.1 * 100 is 110.00000000000001; such a rest is no reason to go up to 111.
  const nearest = Math.round(scaled);
  const whole = Math.abs(scaled - nearest) <= scaled * 1e-14 ? nearest : away ? Math.ceil(scaled) : Math.floor(scaled);
  const rounded = digits < 0 ? whole * factor : whole / factor;
  return ok(n < 0 && rounded !== 0 ? -rounded : rounded);
};

/** The day that an ISO date or timestamp names as it is written, without any time zone. */
type Day = { year: number; month: number; day: number; time: string };

const dayArg = (name: string, arg: AST, state: EvalState): Day | EvalError => {
  const v = state.evaluate(arg);
  if (v.kind === "error") return v;
  const text = toString(v.value).trim();
  if (text === "") return err("EMPTY_DATE", `${name}: the date is empty`);
  const match = toDateTime(v.value) === null ? null : ISO_DATE_TIME.exec(text);
  if (!match) return err("NOT_A_DATE", `${name}: "${shortened(formatValue(v.value))}" is not a date such as 2026-10-12`);
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]), time: text.slice(10) };
};

const DAY_MS = 86_400_000;
/** Days are counted in UTC, where every day has 24 hours. */
const utcDay = (year: number, month: number, day: number): Date => {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date;
};

const datePart =
  (name: string, part: (day: Day) => number): FuncImpl =>
  (args, state) => {
    if (args.length !== 1) return argCountError(name, "1 argument (date)", args.length);
    const day = dayArg(name, args[0]!, state);
    return "kind" in day ? day : ok(part(day));
  };

const weekday = ({ year, month, day }: Day): number => utcDay(year, month, day).getUTCDay() || 7;

/** ISO 8601: a week starts on Monday and belongs to the year of its Thursday. */
const isoWeek = (date: Day): number => {
  const thursday = utcDay(date.year, date.month, date.day + 4 - weekday(date));
  return Math.floor((thursday.getTime() - utcDay(thursday.getUTCFullYear(), 1, 1).getTime()) / (7 * DAY_MS)) + 1;
};

const DATE_UNITS: Record<string, "days" | "weeks" | "months" | "years"> = {
  d: "days",
  day: "days",
  days: "days",
  w: "weeks",
  week: "weeks",
  weeks: "weeks",
  m: "months",
  month: "months",
  months: "months",
  y: "years",
  year: "years",
  years: "years",
};

const addToDate = ({ year, month, day }: Day, count: number, unit: "days" | "weeks" | "months" | "years"): Date => {
  if (unit === "days" || unit === "weeks") return utcDay(year, month, day + count * (unit === "weeks" ? 7 : 1));
  const first = utcDay(year, month + count * (unit === "years" ? 12 : 1), 1);
  // January 31 and one month is the last day of February, not a day in March.
  const last = utcDay(first.getUTCFullYear(), first.getUTCMonth() + 2, 0).getUTCDate();
  return utcDay(first.getUTCFullYear(), first.getUTCMonth() + 1, Math.min(day, last));
};

const FUNCTIONS: Record<string, FuncImpl> = {
  // --- Math ---
  ROUND: (args, state) => {
    if (args.length !== 2) return argCountError("ROUND", "2 arguments (number, digits)", args.length);
    const v = state.evaluate(args[0]!);
    if (v.kind === "error") return v;
    const d = state.evaluate(args[1]!);
    if (d.kind === "error") return d;
    const n = numberArg(v, state, `ROUND: first argument is not a number`);
    if (typeof n !== "number") return n;
    const digits = numberArg(d, state, `ROUND: digits argument is not a number`);
    if (typeof digits !== "number") return digits;
    const factor = Math.pow(10, Math.floor(digits));
    return ok(Math.round(n * factor) / factor);
  },
  ABS: (args, state) => {
    if (args.length !== 1) return argCountError("ABS", "1 argument (number)", args.length);
    const v = state.evaluate(args[0]!);
    if (v.kind === "error") return v;
    const n = numberArg(v, state, `ABS: argument is not a number`);
    if (typeof n !== "number") return n;
    return ok(Math.abs(n));
  },
  SQRT: (args, state) => {
    if (args.length !== 1) return argCountError("SQRT", "1 argument (number)", args.length);
    const v = state.evaluate(args[0]!);
    if (v.kind === "error") return v;
    const n = numberArg(v, state, `SQRT: argument is not a number`);
    if (typeof n !== "number") return n;
    if (n < 0) return err("NON_NUMERIC", `SQRT: argument must be non-negative (got ${n})`);
    return ok(Math.sqrt(n));
  },
  POW: (args, state) => {
    if (args.length !== 2) return argCountError("POW", "2 arguments (base, exponent)", args.length);
    const baseV = state.evaluate(args[0]!);
    if (baseV.kind === "error") return baseV;
    const expV = state.evaluate(args[1]!);
    if (expV.kind === "error") return expV;
    const base = numberArg(baseV, state, `POW: base is not a number`);
    if (typeof base !== "number") return base;
    const exp = numberArg(expV, state, `POW: exponent is not a number`);
    if (typeof exp !== "number") return exp;
    return ok(Math.pow(base, exp));
  },
  MOD: (args, state) => {
    if (args.length !== 2) return argCountError("MOD", "2 arguments (a, b)", args.length);
    const aV = state.evaluate(args[0]!);
    if (aV.kind === "error") return aV;
    const bV = state.evaluate(args[1]!);
    if (bV.kind === "error") return bV;
    const a = numberArg(aV, state, `MOD: first argument is not a number`);
    if (typeof a !== "number") return a;
    const b = numberArg(bV, state, `MOD: second argument is not a number`);
    if (typeof b !== "number") return b;
    if (b === 0) return err("DIV_BY_ZERO", `MOD: divisor is zero`);
    return ok(a % b);
  },

  ROUNDUP: (args, state) => roundTo("ROUNDUP", args, state, true),
  ROUNDDOWN: (args, state) => roundTo("ROUNDDOWN", args, state, false),

  // --- Column aggregates ---
  SUM: (args, state) => aggregateColumn("SUM", args, state, (nums) => nums.reduce((a, b) => a + b, 0)),
  AVG: (args, state) =>
    aggregateColumn("AVG", args, state, (nums) => (nums.length === 0 ? 0 : nums.reduce((a, b) => a + b, 0) / nums.length)),
  MIN: (args, state) => aggregateColumn("MIN", args, state, (nums) => nums.reduce((a, b) => Math.min(a, b), nums[0] ?? 0)),
  MAX: (args, state) => aggregateColumn("MAX", args, state, (nums) => nums.reduce((a, b) => Math.max(a, b), nums[0] ?? 0)),
  COUNT: (args, state) => {
    if (args.length !== 1) return argCountError("COUNT", "1 argument (column name)", args.length);
    const col = collectColumnValues(args[0]!, state);
    if ("kind" in col) return col;
    return ok(col.values.filter((v) => toString(v.value).trim().length > 0).length);
  },
  MEDIAN: (args, state) =>
    aggregateColumn("MEDIAN", args, state, (nums) => {
      if (nums.length === 0) return 0;
      const sorted = [...nums].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
    }),
  UNIQUE: (args, state) => {
    if (args.length !== 1) return argCountError("UNIQUE", "1 argument (column name)", args.length);
    const col = collectColumnValues(args[0]!, state);
    if ("kind" in col) return col;
    // Count distinct NON-EMPTY values, case-sensitive. Empty strings
    // (blank cells) are not "a value" for unique-count purposes —
    // same convention as COUNT().
    const seen = new Set<string>();
    for (const v of col.values) {
      const text = toString(v.value);
      if (text.trim().length === 0) continue;
      const reading = resolve(v);
      seen.add(reading.kind === "number" && reading.whole ? String(reading.value) : text);
    }
    return ok(seen.size);
  },
  STDEV: (args, state) =>
    aggregateColumn("STDEV", args, state, (nums) => {
      // Sample standard deviation (Bessel's correction, n-1 denominator).
      // Matches what most spreadsheet apps default to. Returns 0 for
      // n < 2 (no variance computable).
      if (nums.length < 2) return 0;
      const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
      const variance = nums.reduce((sum, n) => sum + (n - mean) ** 2, 0) / (nums.length - 1);
      return Math.sqrt(variance);
    }),
  COUNTIF: (args, state) => {
    if (args.length !== 2) return argCountError("COUNTIF", "2 arguments (column, value)", args.length);
    const col = collectColumnValues(args[0]!, state);
    if ("kind" in col) return col;
    const valueArg = state.evaluate(args[1]!);
    if (valueArg.kind === "error") return valueArg;
    let count = 0;
    for (const v of col.values) {
      const equal = isEqual(v, valueArg, state.ctx);
      if (typeof equal !== "boolean") return equal;
      if (equal) count++;
    }
    return ok(count);
  },
  SUMIF: (args, state) => {
    if (args.length !== 3) return argCountError("SUMIF", "3 arguments (sumCol, condCol, condValue)", args.length);
    if (!isReference(args[0]!)) return err("TYPE_ERROR", `SUMIF: first argument must be a column name`);
    if (!isReference(args[1]!)) return err("TYPE_ERROR", `SUMIF: second argument must be a column name`);
    const sums = listOf(args[0]!, state);
    if ("kind" in sums) return sums;
    const cells = listOf(args[1]!, state);
    if ("kind" in cells) return cells;
    if (sums.size !== cells.size) return sizeMismatch("SUMIF");
    const condValueArg = state.evaluate(args[2]!);
    if (condValueArg.kind === "error") return condValueArg;
    let total = 0;
    for (let index = 0; index < sums.size; index++) {
      if (sums.isOwn(index)) continue;
      const condResult = cells.at(index);
      if (!condResult) continue;
      if (condResult.kind !== "ok") {
        if (isShown(condResult, cells)) return condResult;
        continue;
      }
      const equal = isEqual(condResult, condValueArg, state.ctx);
      if (typeof equal !== "boolean") return equal;
      if (!equal) continue;
      const n = summand(sums, index, state);
      if (typeof n !== "number") return n;
      total += n;
    }
    return ok(total);
  },

  COUNTIFS: (args, state) => {
    if (args.length < 2 || args.length % 2 === 1)
      return argCountError("COUNTIFS", "pairs of arguments (column, condition, ...)", args.length);
    const rows = matchingRows("COUNTIFS", args, undefined, state);
    return Array.isArray(rows) ? ok(rows.filter(Boolean).length) : rows;
  },
  SUMIFS: (args, state) => {
    if (args.length < 3 || args.length % 2 === 0)
      return argCountError("SUMIFS", "a column and pairs of arguments (sumCol, column, condition, ...)", args.length);
    const sums = listOf(args[0]!, state);
    if ("kind" in sums) return sums;
    const rows = matchingRows("SUMIFS", args.slice(1), sums, state);
    if (!Array.isArray(rows)) return rows;
    let total = 0;
    for (const [index, met] of rows.entries()) {
      const n = met ? summand(sums, index, state) : 0;
      if (typeof n !== "number") return n;
      total += n;
    }
    return ok(total);
  },
  LOOKUP: (args, state) => {
    if (args.length !== 3) return argCountError("LOOKUP", "3 arguments (value, searchCol, resultCol)", args.length);
    const value = state.evaluate(args[0]!);
    if (value.kind === "error") return value;
    if (toString(value.value).trim() === "") return err("EMPTY_SEARCH", "LOOKUP: the value to search for is empty");
    const searched = listOf(args[1]!, state);
    if ("kind" in searched) return searched;
    const results = listOf(args[2]!, state);
    if ("kind" in results) return results;
    if (searched.size !== results.size) return sizeMismatch("LOOKUP");
    const wanted = comparedWith(value, searched);
    for (let index = 0; index < searched.size; index++) {
      const cell = searched.at(index);
      if (cell?.kind === "error" && isShown(cell, searched)) return cell;
      if (cell?.kind !== "ok") continue;
      const equal = isEqual(cell, wanted, state.ctx);
      if (typeof equal !== "boolean") return equal;
      const result = equal ? results.at(index) : null;
      if (result) return result;
    }
    return err("NOT_FOUND", `LOOKUP: "${shortened(shownText(value, state.ctx))}" was not found`);
  },
  RANK: (args, state) => {
    if (args.length !== 2) return argCountError("RANK", "2 arguments (number, column)", args.length);
    const v = state.evaluate(args[0]!);
    if (v.kind === "error") return v;
    const n = numberArg(v, state, `RANK: first argument is not a number`);
    if (typeof n !== "number") return n;
    const col = collectColumnValues(args[1]!, state);
    if ("kind" in col) return col;
    let place = 1;
    for (const value of col.values) {
      const other = numberOf(value, state.ctx);
      if (other === null) continue;
      if (typeof other !== "number") return other;
      if (other > n && !isSameAmount(other, value, n, v)) place++;
    }
    return ok(place);
  },

  PRODUCT: (args, state) => aggregateColumn("PRODUCT", args, state, (nums) => (nums.length === 0 ? 0 : nums.reduce((a, b) => a * b, 1))),

  // --- PERCENT helper — sugar for ROUND(part / total * 100, 2) ---
  PERCENT: (args, state) => {
    if (args.length !== 2) return argCountError("PERCENT", "2 arguments (part, total)", args.length);
    const part = state.evaluate(args[0]!);
    if (part.kind === "error") return part;
    const total = state.evaluate(args[1]!);
    if (total.kind === "error") return total;
    const p = numberArg(part, state, `PERCENT: "part" is not a number`);
    if (typeof p !== "number") return p;
    const t = numberArg(total, state, `PERCENT: "total" is not a number`);
    if (typeof t !== "number") return t;
    if (t === 0) return err("DIV_BY_ZERO", `PERCENT: total is zero`);
    return ok(Math.round((p / t) * 10000) / 100);
  },
  PROGRESS: (args, state) => {
    if (args.length !== 1 && args.length !== 2) return argCountError("PROGRESS", "1 ratio or 2 arguments (done, total)", args.length);
    const doneResult = state.evaluate(args[0]!);
    if (doneResult.kind === "error") return doneResult;
    const done = numberArg(doneResult, state, `PROGRESS: first argument is not a number`);
    if (typeof done !== "number") return done;

    if (args.length === 1) {
      return ok(createProgressValue(done, `${Math.round(clampProgress(done) * 100)}%`));
    }

    const totalResult = state.evaluate(args[1]!);
    if (totalResult.kind === "error") return totalResult;
    const total = numberArg(totalResult, state, `PROGRESS: total is not a number`);
    if (typeof total !== "number") return total;
    if (total === 0) return err("DIV_BY_ZERO", `PROGRESS: total is zero`);
    return ok(createProgressValue(done / total, `${formatValue(done)}/${formatValue(total)}`));
  },

  // --- Row aggregates ---
  ROWSUM: (args, state) => {
    if (args.length !== 0) return argCountError("ROWSUM", "no arguments", args.length);
    const nums = rowNumbers(state);
    return Array.isArray(nums) ? ok(nums.reduce((a, b) => a + b, 0)) : nums;
  },
  ROWAVG: (args, state) => {
    if (args.length !== 0) return argCountError("ROWAVG", "no arguments", args.length);
    const nums = rowNumbers(state);
    if (!Array.isArray(nums)) return nums;
    return ok(nums.length === 0 ? 0 : nums.reduce((a, b) => a + b, 0) / nums.length);
  },

  // --- Conditional ---
  IF: (args, state) => {
    if (args.length !== 3) return argCountError("IF", "3 arguments (condition, then, else)", args.length);
    const cond = state.evaluate(args[0]!);
    if (cond.kind === "error") return cond;
    return isTruthy(cond) ? state.evaluate(args[1]!) : state.evaluate(args[2]!);
  },
  IFEMPTY: (args, state) => {
    if (args.length !== 2) return argCountError("IFEMPTY", "2 arguments (value, fallback)", args.length);
    // For column refs we check the RAW cell text for emptiness so a
    // formula that legitimately returns an empty string isn't replaced
    // with the fallback. For other expressions, "empty" means empty
    // string after evaluation.
    const first = args[0]!;
    if (first.kind === "col" || first.kind === "cell") {
      const area = state.table.area(first, state.ctx.currentRow);
      if ("kind" in area) return area;
      const raw = area.top === 0 ? state.ctx.headers[area.left] : state.ctx.rows[area.top - 1]?.[area.left];
      return (raw ?? "").trim().length === 0 ? state.evaluate(args[1]!) : state.table.at(area.top, area.left);
    }
    const v = state.evaluate(args[0]!);
    if (v.kind === "error") return v;
    if (typeof v.value === "string" && v.value.length === 0) return state.evaluate(args[1]!);
    return v;
  },
  IFS: (args, state) => {
    if (args.length < 2) return argCountError("IFS", "pairs of arguments (condition, value, ...)", args.length);
    for (let pair = 0; pair + 1 < args.length; pair += 2) {
      const cond = state.evaluate(args[pair]!);
      if (cond.kind === "error") return cond;
      if (isTruthy(cond)) return state.evaluate(args[pair + 1]!);
    }
    // A last argument without a partner is the value for every other case.
    return args.length % 2 === 1 ? state.evaluate(args.at(-1)!) : ok("");
  },
  IFERROR: (args, state) => {
    if (args.length !== 2) return argCountError("IFERROR", "2 arguments (formula, fallback)", args.length);
    const v = state.evaluate(args[0]!);
    if (v.kind === "error") return state.evaluate(args[1]!);
    return v;
  },

  // --- Logical combinators ---
  // Result is returned as numeric 1/0 to match the rest of the engine's
  // boolean handling (comparison operators do the same). Short-circuit
  // evaluation: AND stops on first false, OR stops on first true — so
  // expensive sub-expressions in later args are skipped when the
  // outcome is already decided.
  AND: (args, state) => {
    if (args.length === 0) return argCountError("AND", "at least 1 argument", args.length);
    for (const a of args) {
      const v = state.evaluate(a);
      if (v.kind === "error") return v;
      if (!isTruthy(v)) return ok(0);
    }
    return ok(1);
  },
  OR: (args, state) => {
    if (args.length === 0) return argCountError("OR", "at least 1 argument", args.length);
    for (const a of args) {
      const v = state.evaluate(a);
      if (v.kind === "error") return v;
      if (isTruthy(v)) return ok(1);
    }
    return ok(0);
  },
  NOT: (args, state) => {
    if (args.length !== 1) return argCountError("NOT", "1 argument", args.length);
    const v = state.evaluate(args[0]!);
    if (v.kind === "error") return v;
    return ok(isTruthy(v) ? 0 : 1);
  },
  CONTAINS: (args, state) => {
    if (args.length !== 2) return argCountError("CONTAINS", "2 arguments (haystack, needle)", args.length);
    const h = state.evaluate(args[0]!);
    if (h.kind === "error") return h;
    const n = state.evaluate(args[1]!);
    if (n.kind === "error") return n;
    return ok(toString(h.value).includes(toString(n.value)) ? 1 : 0);
  },

  // --- String ---
  CONCAT: (args, state) => {
    let out = "";
    let written: Value["written"];
    const condition = conditionInParts();
    let known = false;
    for (const a of args) {
      const v = state.evaluate(a);
      if (v.kind === "error") return v;
      const text = toString(v.value);
      const mark = markOf({ kind: "ok", value: text, written: v.written }, text);
      known ||= mark !== undefined && mark === v.written && mark !== "quoted";
      written = commonMark(written, mark);
      condition.add(v, text);
      out += text;
      if (out.length > MAX_RESULT_LENGTH) break;
    }
    const result = state.table.built(out, state);
    if (result.kind === "error") return result;
    // Unless `&` or JOIN wrote one of the parts, the text follows the rule for text that a formula builds.
    return { ...result, written: known || written === "quoted" ? written : undefined, condition: condition.found() };
  },
  UPPER: (args, state) => {
    if (args.length !== 1) return argCountError("UPPER", "1 argument (text)", args.length);
    const v = state.evaluate(args[0]!);
    if (v.kind === "error") return v;
    return { kind: "ok", value: toString(v.value).toUpperCase(), written: v.written };
  },
  LOWER: (args, state) => {
    if (args.length !== 1) return argCountError("LOWER", "1 argument (text)", args.length);
    const v = state.evaluate(args[0]!);
    if (v.kind === "error") return v;
    return { kind: "ok", value: toString(v.value).toLowerCase(), written: v.written };
  },
  LEN: (args, state) => {
    if (args.length !== 1) return argCountError("LEN", "1 argument (text)", args.length);
    const v = state.evaluate(args[0]!);
    if (v.kind === "error") return v;
    return ok(toString(v.value).length);
  },
  SUBSTRING: (args, state) => {
    if (args.length !== 3) return argCountError("SUBSTRING", "3 arguments (text, start, length) — 0-indexed", args.length);
    const text = state.evaluate(args[0]!);
    if (text.kind === "error") return text;
    const start = state.evaluate(args[1]!);
    if (start.kind === "error") return start;
    const length = state.evaluate(args[2]!);
    if (length.kind === "error") return length;
    const s = toString(text.value);
    const startN = numberArg(start, state, `SUBSTRING: start is not a number`);
    if (typeof startN !== "number") return startN;
    const lenN = numberArg(length, state, `SUBSTRING: length is not a number`);
    if (typeof lenN !== "number") return lenN;
    const startI = Math.max(0, Math.floor(startN));
    const endI = Math.max(startI, startI + Math.floor(lenN));
    return { kind: "ok", value: s.slice(startI, endI), written: text.written };
  },
  TRIM: (args, state) => {
    if (args.length !== 1) return argCountError("TRIM", "1 argument (text)", args.length);
    const v = state.evaluate(args[0]!);
    if (v.kind === "error") return v;
    return { ...v, value: toString(v.value).trim(), typed: undefined, shown: undefined };
  },
  LEFT: (args, state) => {
    if (args.length !== 2) return argCountError("LEFT", "2 arguments (text, n)", args.length);
    const text = state.evaluate(args[0]!);
    if (text.kind === "error") return text;
    const nArg = state.evaluate(args[1]!);
    if (nArg.kind === "error") return nArg;
    const n = numberArg(nArg, state, `LEFT: n is not a number`);
    if (typeof n !== "number") return n;
    return { kind: "ok", value: toString(text.value).slice(0, Math.max(0, Math.floor(n))), written: text.written };
  },
  RIGHT: (args, state) => {
    if (args.length !== 2) return argCountError("RIGHT", "2 arguments (text, n)", args.length);
    const text = state.evaluate(args[0]!);
    if (text.kind === "error") return text;
    const nArg = state.evaluate(args[1]!);
    if (nArg.kind === "error") return nArg;
    const n = numberArg(nArg, state, `RIGHT: n is not a number`);
    if (typeof n !== "number") return n;
    const s = toString(text.value);
    const take = Math.max(0, Math.floor(n));
    return { kind: "ok", value: take === 0 ? "" : s.slice(-take), written: text.written };
  },
  REPLACE: (args, state) => {
    if (args.length !== 3) return argCountError("REPLACE", "3 arguments (text, search, replacement)", args.length);
    const text = state.evaluate(args[0]!);
    if (text.kind === "error") return text;
    const search = state.evaluate(args[1]!);
    if (search.kind === "error") return search;
    const replacement = state.evaluate(args[2]!);
    if (replacement.kind === "error") return replacement;
    const searchStr = toString(search.value);
    if (searchStr.length === 0) {
      // `replaceAll` with empty needle inserts the replacement between
      // every character — almost never the user's intent and slow on
      // long strings. Reject explicitly.
      return err("PARSE_ERROR", `REPLACE: search string must be non-empty`);
    }
    const parts = toString(text.value).split(searchStr);
    const inserted = toString(replacement.value);
    // The length is known before the text is built: a stranger's formula must not fill the memory first.
    if ((parts.length - 1) * inserted.length > MAX_RESULT_LENGTH)
      return state.table.built(inserted.repeat(Math.ceil(MAX_RESULT_LENGTH / inserted.length) + 1), state);
    const result = state.table.built(parts.join(inserted), state);
    if (result.kind === "error") return result;
    return { ...result, written: parts.length > 1 ? markAfterReplacing(text.written, searchStr, inserted) : text.written };
  },
  JOIN: (args, state) => {
    if (args.length !== 1 && args.length !== 2) return argCountError("JOIN", "1 or 2 arguments (column, separator?)", args.length);
    const col = collectColumnValues(args[0]!, state);
    if ("kind" in col) return col;
    const separator: Evaluated = args[1] ? state.evaluate(args[1]) : ok(", ");
    if (separator.kind === "error") return separator;
    const parts = function* (): Generator<Value> {
      let first = true;
      for (const v of col.values) {
        const shown = shownText(v, state.ctx).trim();
        if (shown === "") continue;
        if (!first) yield separator;
        first = false;
        yield { ...v, shown };
      }
    };
    return joinedText(parts(), state);
  },

  // --- Date / time helpers ---
  // Plain-ISO formatting — local timezone, no offset suffix. Same
  // convention as the `/now` `/date` slash commands so a doc-wide
  // search for a date string matches both sources.
  NOW: (args) => {
    if (args.length !== 0) return argCountError("NOW", "no arguments", args.length);
    const d = new Date();
    const pad = (n: number) => n.toString().padStart(2, "0");
    return ok(
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
    );
  },
  TODAY: (args) => {
    if (args.length !== 0) return argCountError("TODAY", "no arguments", args.length);
    const d = new Date();
    const pad = (n: number) => n.toString().padStart(2, "0");
    return ok(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
  },
  DATEADD: (args, state) => {
    if (args.length < 2 || args.length > 3) return argCountError("DATEADD", "2 or 3 arguments (date, count, unit?)", args.length);
    const date = dayArg("DATEADD", args[0]!, state);
    if ("kind" in date) return date;
    const countV = state.evaluate(args[1]!);
    if (countV.kind === "error") return countV;
    const count = numberArg(countV, state, `DATEADD: count is not a number`);
    if (typeof count !== "number") return count;
    const unitV = args[2] ? state.evaluate(args[2]) : ok("days");
    if (unitV.kind === "error") return unitV;
    const name = toString(unitV.value).trim().toLowerCase();
    const unit = Object.hasOwn(DATE_UNITS, name) ? DATE_UNITS[name] : undefined;
    if (!unit)
      return err("PARSE_ERROR", `DATEADD: unknown unit "${shortened(name)}" — use one of d / w / m / y (or days, weeks, months, years)`);
    const moved = addToDate(date, Math.trunc(withoutRest(count, countV)), unit);
    const year = moved.getUTCFullYear();
    if (!(year >= 1 && year <= 9999)) return err("NOT_A_DATE", `DATEADD: the result is not a date between the years 1 and 9999`);
    return ok(moved.toISOString().slice(0, 10) + date.time);
  },
  YEAR: datePart("YEAR", ({ year }) => year),
  MONTH: datePart("MONTH", ({ month }) => month),
  DAY: datePart("DAY", ({ day }) => day),
  WEEKDAY: datePart("WEEKDAY", weekday),
  WEEK: datePart("WEEK", isoWeek),
  DATEDIFF: (args, state) => {
    if (args.length < 2 || args.length > 3) return argCountError("DATEDIFF", "2 or 3 arguments (d1, d2, unit?)", args.length);
    const d1V = state.evaluate(args[0]!);
    if (d1V.kind === "error") return d1V;
    const d2V = state.evaluate(args[1]!);
    if (d2V.kind === "error") return d2V;
    // ISO values follow the comparison operators, so a date without a
    // time is local midnight and an impossible one such as 2026-02-30 is
    // no date; other text keeps the Date parser's reading.
    const instant = (v: EvalValue): number =>
      ISO_DATE_TIME.test(toString(v).trim()) ? (toDateTime(v) ?? Number.NaN) : new Date(toString(v)).getTime();
    const t1 = instant(d1V.value);
    const t2 = instant(d2V.value);
    if (Number.isNaN(t1)) return err("PARSE_ERROR", `DATEDIFF: first argument is not a valid date`);
    if (Number.isNaN(t2)) return err("PARSE_ERROR", `DATEDIFF: second argument is not a valid date`);
    let unit = "days";
    if (args.length === 3) {
      const u = state.evaluate(args[2]!);
      if (u.kind === "error") return u;
      unit = toString(u.value).toLowerCase();
    }
    // Two dates are whole days apart, also across a daylight saving change.
    const dayMs = 1000 * 60 * 60 * 24;
    const wholeDays = ISO_DATE.test(toString(d1V.value).trim()) && ISO_DATE.test(toString(d2V.value).trim());
    const diffMs = wholeDays ? Math.round((t2 - t1) / dayMs) * dayMs : t2 - t1;
    switch (unit) {
      case "ms":
      case "milliseconds":
        return ok(diffMs);
      case "s":
      case "seconds":
        return ok(diffMs / 1000);
      case "m":
      case "minutes":
        return ok(diffMs / (1000 * 60));
      case "h":
      case "hours":
        return ok(diffMs / (1000 * 60 * 60));
      case "d":
      case "days":
        return ok(diffMs / (1000 * 60 * 60 * 24));
      default:
        return err("PARSE_ERROR", `DATEDIFF: unknown unit "${unit}" — use one of ms / s / m / h / d (or full names)`);
    }
  },
};

// Function aliases — same impl, alternate name.
FUNCTIONS["MEAN"] = FUNCTIONS["AVG"]!;
FUNCTIONS["ROWMEAN"] = FUNCTIONS["ROWAVG"]!;

const FUNCTION_NAMES = Object.keys(FUNCTIONS);

// -- Binop application --------------------------------------------------------

/**
 * The two numbers the ordering operators compare, or null when the
 * values have no common order. Two dates compare as instants and never
 * with a number or other text, so `2026-10-12` is not `2026`. Text with
 * a unit, such as `5 €`, compares by its leading number, as does text
 * against text: `5 €` and `5.00 €` are neither smaller nor greater than
 * each other, even though `==` tells their texts apart.
 */
const orderedPair = (l: Value, r: Value, ctx: EvalContext): [number, number] | null | EvalError => {
  const ld = instantOf(l);
  const rd = instantOf(r);
  if (ld !== null || rd !== null) return ld !== null && rd !== null ? [ld, rd] : null;
  return numberPair(l, r, ctx);
};

const numberPair = (l: Value, r: Value, ctx: EvalContext): [number, number] | null | EvalError => {
  const ln = numberOf(l, ctx);
  if (ln !== null && typeof ln !== "number") return ln;
  const rn = numberOf(r, ctx);
  if (rn !== null && typeof rn !== "number") return rn;
  return ln !== null && rn !== null ? [ln, rn] : null;
};

const applyBinop = (op: Exclude<BinOp, "&">, l: Value, r: Value, ctx: EvalContext): Evaluated => {
  if (op === "==" || op === "!=") {
    const equal = isEqual(l, r, ctx);
    if (typeof equal !== "boolean") return equal;
    return ok((op === "==" ? equal : !equal) ? 1 : 0);
  }
  if (op === "<" || op === "<=" || op === ">" || op === ">=") {
    const pair = orderedPair(l, r, ctx);
    if (pair === null) {
      return toDateTime(l.value) !== null || toDateTime(r.value) !== null
        ? err("TYPE_ERROR", `Cannot compare a date with a value that is not a date using "${op}"`)
        : err("NON_NUMERIC", `Cannot compare non-numeric values with "${op}"`);
    }
    if (!Array.isArray(pair)) return pair;
    const [a, b] = pair;
    if (op === "<") return ok(a < b ? 1 : 0);
    if (op === "<=") return ok(a <= b ? 1 : 0);
    if (op === ">") return ok(a > b ? 1 : 0);
    return ok(a >= b ? 1 : 0);
  }
  const pair = numberPair(l, r, ctx);
  if (pair === null) {
    return err("NON_NUMERIC", `Cannot compute non-numeric values with "${op}"`);
  }
  if (!Array.isArray(pair)) return pair;
  const [ln, rn] = pair;
  switch (op) {
    case "+":
      return ok(ln + rn);
    case "-":
      return ok(ln - rn);
    case "*":
      return ok(ln * rn);
    case "^":
      return Number.isNaN(ln ** rn) ? err("NON_NUMERIC", `${ln} ^ ${rn} has no result`) : ok(ln ** rn);
    case "/":
      if (rn === 0) return err("DIV_BY_ZERO", `Division by zero`);
      return ok(ln / rn);
  }
};

// -- Visitor ------------------------------------------------------------------

const evaluateAst = (ast: AST, state: EvalState): Evaluated => {
  switch (ast.kind) {
    case "num":
      return { kind: "ok", value: ast.value, exact: true };
    case "str":
      return { kind: "ok", value: ast.value, written: "quoted" };
    case "range":
    case "gone": {
      const area = state.table.area(ast, state.ctx.currentRow);
      if ("kind" in area) return area;
      const name = state.table.nameOf(ast);
      return err("NEEDS_FUNCTION", `"${name}" is more than one cell and needs a function`, `SUM(${name})`);
    }
    case "col":
    case "cell": {
      const area = state.table.area(ast, state.ctx.currentRow);
      return "kind" in area ? area : state.table.at(area.top, area.left);
    }
    case "neg": {
      const v = state.evaluate(ast.operand);
      if (v.kind === "error") return v;
      const n = numberArg(v, state, `Cannot negate non-numeric value`);
      if (typeof n !== "number") return n;
      return v.exact ? { kind: "ok", value: -n, exact: true } : ok(-n);
    }
    case "binop": {
      // `a + b + c + …` leans to the left as deep as it is long; walk down instead of recursing.
      const steps: Extract<AST, { kind: "binop" }>[] = [];
      let first: AST = ast;
      while (first.kind === "binop") {
        steps.push(first);
        first = first.left;
      }
      let left = state.evaluate(first);
      while (steps.length && left.kind === "ok") {
        const { op, right: operand } = steps.pop()!;
        const right = state.evaluate(operand);
        if (right.kind === "error") return right;
        if (op !== "&") {
          left = applyBinop(op, left, right, state.ctx);
          continue;
        }
        // `a & b & c` is one text, so that it is not read again for every part.
        const parts = [left, right];
        while (steps.at(-1)?.op === "&") {
          const next = state.evaluate(steps.pop()!.right);
          if (next.kind === "error") return next;
          parts.push(next);
        }
        left = joinedText(parts, state);
      }
      return left;
    }
    case "call": {
      const fn = FUNCTIONS[ast.name.toUpperCase()];
      if (!fn) {
        const suggestion = findClosest(ast.name.toUpperCase(), FUNCTION_NAMES);
        return err("UNKNOWN_FUNCTION", `Unknown function "${ast.name}"${suggestion ? ` — did you mean "${suggestion}"?` : ""}`, suggestion);
      }
      return fn(ast.args, state);
    }
  }
};

// =============================================================================
// Public API
// =============================================================================

/**
 * Evaluate a formula string against a table context.
 *
 * The leading `=` is required (it's the marker that distinguishes a
 * formula from a literal cell value). Whitespace is ignored.
 */
export const evaluateFormula = (source: string, ctx: EvalContext): EvalResult =>
  publicResult(resultsOf(ctx).formula(source, ctx.currentRow, ctx.currentCol));

const numberFormats = new Map<string, Intl.NumberFormat>();
const numberFormat = (locale: string): Intl.NumberFormat => {
  let format = numberFormats.get(locale);
  if (!format) {
    format = new Intl.NumberFormat(locale, { maximumFractionDigits: SHOWN_DECIMALS, useGrouping: false });
    numberFormats.set(locale, format);
  }
  return format;
};

const DONE_OF_TOTAL = /^(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)$/;

/** Format an `EvalResult` value for display in a cell, without a language with a decimal point. */
export const formatValue = (value: EvalValue, locale?: string): string => {
  const progress = parseProgressValue(value);
  if (progress) {
    const amounts = locale ? DONE_OF_TOTAL.exec(progress.label) : null;
    return amounts ? `${formatValue(Number(amounts[1]), locale)}/${formatValue(Number(amounts[2]), locale)}` : progress.label;
  }
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "string") return value;
  if (Number.isNaN(value)) return "NaN";
  if (!Number.isFinite(value)) return value > 0 ? "∞" : "-∞";
  if (locale) return numberFormat(locale).format(value);
  // Strip trailing zeros from decimal display but keep up to 6 places.
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(SHOWN_DECIMALS).replace(/0+$/, "").replace(/\.$/, "");
};

/** A failed formula as its cell shows it: the source and, when a number could
 *  not be read, the text to look for. The full message goes into the title. */
export const formulaErrorText = (source: string, error: EvalError): string => (error.unread ? `${source}: ${error.unread.text}?` : source);

/** Whether a cell value is a formula (starts with `=`, no extra space). */
export const isFormula = (cell: string): boolean => cell.startsWith("=");

/** Aggregate-function names — used by the total-row heuristic. */
const AGGREGATE_FNS = ["SUM", "AVG", "MEAN", "MIN", "MAX", "COUNT", "MEDIAN", "ROWSUM", "ROWAVG", "ROWMEAN"];

const ONE_ROW = /^[A-Z]+\(\s*\$?[A-Z]{1,3}\$?(\d+)\s*:\s*\$?[A-Z]{1,3}\$?\1\s*\)$/;

/**
 * Heuristic: a row is a "total" / summary row when at least half of
 * its FORMULA cells use aggregate functions (`SUM`, `AVG`, `MEDIAN`,
 * etc.). Non-formula cells (literal text, empty cells) are ignored
 * entirely — only the formulas in the row factor into the ratio. So
 * a row like `["Total", "", "", "=SUM(price)"]` is true (1 / 1
 * formula cell is an aggregate) and a row of mostly hand-typed
 * numbers stays false even if it has one computed cell.
 *
 * Renderers tag matching `<tr>` with `md-table-total-row` for the
 * subtle bg + bold styling.
 */
export const isTotalRow = (rowTexts: string[]): boolean => {
  let formulaCells = 0;
  let aggregateCells = 0;
  for (const text of rowTexts) {
    if (!isFormula(text)) continue;
    formulaCells++;
    const stripped = text.slice(1).trim().toUpperCase();
    // `=SUM(B4:D4)` adds up its own row, as in every other row of the table.
    if (ONE_ROW.test(stripped)) continue;
    for (const fn of AGGREGATE_FNS) {
      if (stripped === fn || stripped === `${fn}()` || stripped.startsWith(`${fn}(`)) {
        aggregateCells++;
        break;
      }
    }
  }
  return formulaCells > 0 && aggregateCells / formulaCells >= 0.5;
};
