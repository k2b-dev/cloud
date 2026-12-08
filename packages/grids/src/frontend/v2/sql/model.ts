import type { Field } from "../../../engine/model";
import { csvTextNeedsProtection } from "../../../service/export-csv";
import type { SavedSql, SqlList, SqlOutcome, SqlProblem, SqlRun } from "../../../v2/sql";

/** What a column of a read view stores, for the console's list of tables: the field's kind and what it adds. */
export type SqlFieldInfo = {
  name: string;
  /** A field's type; `id`, `state` and `stamp` for the columns every view has. */
  kind: Field["type"] | "formula" | "id" | "state" | "stamp";
  /** The table a reference points to. */
  target?: string;
  /** A stored integer with this many decimal places; with a currency of two, cents. */
  scale?: number;
  currency?: string;
  /** Stored as JSON text: people, lists, files and app references. */
  json?: boolean;
};

export type SqlTableInfo = { name: string; label: string; fields: SqlFieldInfo[] };

/** Everything the console shows on its first render; the server reads it, the island takes it over. */
export type SqlConsoleData = {
  baseId: string;
  baseName: string;
  tables: SqlTableInfo[];
  /** The first page of each list; the island reads further pages on request. */
  saved: SqlList<SavedSql>;
  runs: SqlList<SqlRun>;
  /** The saved query open now, from the address (`?q=`); it may stand past the first page of `saved`. */
  open: SavedSql | null;
  /** The text the editor starts with: the open saved query, else the last run, else the first table's first rows. */
  text: string;
  /** The panel provider that can look at the base with the person, such as an assistant; none when there is none. */
  assistant: { provider: string; label: string } | null;
  /** The moment the page was read and the person's time zone, so the server and the browser write the same dates. */
  now: string;
  timeZone: string;
};

export type { SavedSql, SqlList, SqlOutcome, SqlProblem, SqlRun };

/** A list that fits one page. */
export const listOf = <T>(items: T[]): SqlList<T> => ({ items, total: items.length, next: null });

/** The first text for a base: the open saved query, the person's last run, or the first rows of its first table. */
export const firstText = (tables: readonly SqlTableInfo[], saved: SavedSql | undefined, runs: readonly SqlRun[]): string =>
  saved?.sql ?? runs[0]?.sql ?? (tables[0] ? `SELECT * FROM ${tables[0].name} LIMIT 100` : "SELECT 1");

/** Rows the result table draws; the rest stay loaded for the CSV (mockup: "6.204 weitere geladene Zeilen"). */
export const ROWS_SHOWN = 1_000;

/**
 * A value as the CSV writes it: text quoted when it needs to be, JSON for anything else that is not a number. A text a
 * spreadsheet would read as a formula gets a `'` first, by the rule of Grids' other CSV exports; a number stays as it
 * is, so `-5` stays a number.
 */
const csvValue = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  const raw = typeof value === "string" ? value : JSON.stringify(value);
  const text = csvTextNeedsProtection(raw) ? `'${raw}` : raw;
  return /[",\n\r;]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/** The rows of a result as CSV with a header line, as they came: stored integers stay integers. */
export const csvOf = (columns: readonly { name: string }[], rows: readonly unknown[][]): string =>
  [columns.map((c) => csvValue(c.name)).join(","), ...rows.map((row) => row.map(csvValue).join(","))].join("\r\n");

/** A query with its line ends as the editor holds them: `\r\n` and a lone `\r` become `\n`. */
export const withLineFeeds = (sql: string): string => sql.replace(/\r\n?/g, "\n");

/** The offset of a line's start in a text, its lines counted from 1. */
const lineStart = (text: string, line: number) =>
  text
    .split("\n")
    .slice(0, line - 1)
    .reduce((sum, one) => sum + one.length + 1, 0);

/** The offset of a place in the text as the server names it: a line and a character, a character one code point. */
export const offsetOfPlace = (text: string, line: number, column: number): number =>
  lineStart(text, line) + [...(text.split("\n")[line - 1] ?? "")].slice(0, column - 1).join("").length;

let graphemes: Intl.Segmenter | undefined;
/** The offset of the caret as the editor names it: a line and a character, an emoji of several code points one. */
export const offsetOfCaret = (text: string, caret: { line: number; column: number }): number => {
  graphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const before = [...graphemes.segment(text.split("\n")[caret.line - 1] ?? "")].slice(0, caret.column - 1);
  return lineStart(text, caret.line) + before.reduce((sum, part) => sum + part.segment.length, 0);
};

/** Where a word starts and ends around `at`, for completion: letters, digits and `_` only. */
export const wordAt = (text: string, at: number): { start: number; word: string; qualifier: string | null } => {
  let start = at;
  while (start > 0 && /[A-Za-z0-9_]/.test(text[start - 1]!)) start--;
  const word = text.slice(start, at);
  let qualifier: string | null = null;
  if (text[start - 1] === ".") {
    let q = start - 1;
    while (q > 0 && /[A-Za-z0-9_]/.test(text[q - 1]!)) q--;
    qualifier = text.slice(q, start - 1).toLowerCase() || null;
  }
  return { start, word, qualifier };
};

/** The tables a query names with their aliases: `FROM rechnungen AS r JOIN kunden k` → r → rechnungen, k → kunden. */
export const aliasesOf = (text: string, tables: readonly SqlTableInfo[]): Map<string, SqlTableInfo> => {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const aliases = new Map<string, SqlTableInfo>();
  const pattern = /\b([a-z_][a-z0-9_]*)(?:\s+(?:as\s+)?([a-z_][a-z0-9_]*))?/gi;
  const keywords = new Set([
    "on",
    "where",
    "join",
    "left",
    "inner",
    "cross",
    "group",
    "order",
    "limit",
    "using",
    "natural",
    "union",
    "and",
    "or",
  ]);
  for (const match of text.matchAll(pattern)) {
    const table = byName.get(match[1]!.toLowerCase());
    if (!table) continue;
    aliases.set(table.name, table);
    const alias = match[2]?.toLowerCase();
    if (alias && !keywords.has(alias) && !byName.has(alias)) aliases.set(alias, table);
  }
  return aliases;
};
