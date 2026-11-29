import type { PublicDslQueryPreviewResponse } from "../../../api/gql-public";

// What a query's result says at a glance, from the result alone: whether all of it is on the page, the one column it
// adds up (the share of each row in it), its total row, the order its source asks for, and its words over the table.

export type QueryResult = Extract<PublicDslQueryPreviewResponse, { ok: true }>;
export type ResultColumn = QueryResult["columns"][number];

const NUMERIC = new Set(["number", "percent", "duration", "rollup", "decimal", "count", "sum", "avg", "min", "max"]);

/** A column that holds numbers: a numeric field or an aggregate. */
export const isNumericColumn = (column: ResultColumn, fieldType?: string) => NUMERIC.has(fieldType ?? column.aggregate ?? column.type);

/** All of the result is on this page: the first page, and no next one. */
export const isWhole = (result: QueryResult) => (result.page?.start ?? 0) === 0 && !result.page?.nextCursor && !result.truncated;

const numberOf = (value: unknown): number | null => {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(number) ? number : null;
};

/**
 * The column whose share of each row answers "how is it split": the first sum (else the first count) of a grouped
 * result that is whole on the page, with no value below zero and a total above it. Anything else has no share: a
 * share of one page, of a negative amount or of rows that are no groups would say something untrue.
 */
export const shareColumn = (result: QueryResult): { column: ResultColumn; total: number } | null => {
  if (result.mode !== "groups" || result.rows.length < 2 || !isWhole(result)) return null;
  const column = result.columns.find((each) => each.aggregate === "sum") ?? result.columns.find((each) => each.aggregate === "count");
  if (!column) return null;
  let total = 0;
  for (const row of result.rows) {
    const value = numberOf(row.values[column.key]);
    if (value === null) continue;
    if (value < 0) return null;
    total += value;
  }
  return total > 0 ? { column, total } : null;
};

/** The share of one row in the share column, from 0 to 1; a row without a value has none. */
export const shareOfRow = (row: QueryResult["rows"][number], share: { column: ResultColumn; total: number }) =>
  (numberOf(row.values[share.column.key]) ?? 0) / share.total;

/**
 * The total row of a grouped result that is whole on the page: the sum of each sum and count column. Averages,
 * minimums and maximums have no total. Fewer than two groups need none.
 */
export const totalsOf = (result: QueryResult): Record<string, number> | null => {
  if (result.mode !== "groups" || result.rows.length < 2 || !isWhole(result)) return null;
  const columns = result.columns.filter((column) => column.aggregate === "sum" || column.aggregate === "count");
  if (columns.length === 0) return null;
  return Object.fromEntries(
    columns.map((column) => [column.key, result.rows.reduce((sum, row) => sum + (numberOf(row.values[column.key]) ?? 0), 0)]),
  );
};

/** How many records the groups come from: the total of the first count, when the result is whole. */
export const recordsBehind = (result: QueryResult): number | null => {
  const column = result.columns.find((each) => each.aggregate === "count");
  if (!column || result.mode !== "groups" || !isWhole(result)) return null;
  return result.rows.reduce((sum, row) => sum + (numberOf(row.values[column.key]) ?? 0), 0);
};

/** A count of things that are late, by its name ("Überfällig", "overdue"): a value above zero reads as a problem. */
export const isOverdueColumn = (column: ResultColumn) => column.aggregate === "count" && /überfällig|overdue/i.test(column.label);

const unquote = (name: string) => (name.startsWith('"') && name.endsWith('"') ? name.slice(1, -1).replaceAll('""', '"') : name);

/**
 * The order the source asks for, as the result's column it sorts by: its first `sort` clause ("sort total desc",
 * `sort "Betrag" asc`), matched to a column's key or name. Another order (a formula, a field not in the result) says
 * nothing here.
 */
export const sortOf = (source: string, columns: readonly ResultColumn[]): { key: string; direction: "ascending" | "descending" } | null => {
  const clause = /^\s*sort\s+("(?:""|[^"])+"|[^\s,]+)(?:\s+(asc|desc))?/im.exec(source);
  if (!clause) return null;
  const name = unquote(clause[1]!).toLowerCase();
  const column = columns.find((each) => each.key.toLowerCase() === name || each.label.toLowerCase() === name);
  return column ? { key: column.key, direction: clause[2]?.toLowerCase() === "desc" ? "descending" : "ascending" } : null;
};

/** The source as one line for the toolbar: its lines joined by a space, runs of space as one. */
export const sourceLine = (source: string) => source.replace(/\s+/g, " ").trim();
