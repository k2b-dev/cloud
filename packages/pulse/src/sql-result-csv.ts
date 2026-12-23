import type { SqlResult } from "./service/sql-service";

// Spreadsheet imports may also split on semicolons. Protect text that would be evaluated, including column aliases.
// Keep real numbers numeric. A JSON export is lossless when the difference between a number and text matters.
const cell = (value: unknown) => {
  if (value == null) return "";
  if (typeof value === "number") return String(value);
  const raw = typeof value === "string" ? value : JSON.stringify(value);
  const text = /^\s*[=+\-@]|^[\t\r\n]/u.test(raw) ? "'" + raw : raw;
  return /[",;\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
};

export function* sqlCsvLines(result: Pick<SqlResult, "columns" | "rows">) {
  yield result.columns.map((column) => cell(column.name)).join(",");
  for (const row of result.rows) yield row.map(cell).join(",");
}
