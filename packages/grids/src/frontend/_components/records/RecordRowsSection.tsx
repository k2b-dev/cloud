import type { PublicField as GridField } from "../../../api/public-dto";
import { compactDate, compactNumber } from "../records-view/record-cell-format";
import { choiceOptions, columnSum } from "./record-page-model";

type ListColumn = { id: string; name: string; type: string; config?: Record<string, unknown>; detailsOnly?: boolean };
type ListRow = Record<string, unknown>;
const CURRENCY = /^[A-Z]{3}$/;

/** The columns of an object list as its field declares them; columns only for details stay in the edit dialog. */
const listColumns = (field: GridField): ListColumn[] => {
  const columns = (field.config as { fields?: unknown }).fields;
  if (!Array.isArray(columns)) return [];
  return columns.filter(
    (column): column is ListColumn =>
      Boolean(column) &&
      typeof column === "object" &&
      typeof column.id === "string" &&
      typeof column.name === "string" &&
      !column.detailsOnly,
  );
};

/**
 * The rows a record holds in an object list (the parts of an order), as the record's page draws them in a small table
 * with their sum (mockup section 4, "Teile 3 … Summe"): each column's values as text, figures at the end of their
 * column, and the list's total.
 */
export const recordRows = (input: { field: GridField; value: unknown; now: Date; timeZone?: string; locale: string }) => {
  const rows: ListRow[] = Array.isArray(input.value)
    ? input.value.filter((row): row is ListRow => Boolean(row) && typeof row === "object")
    : [];
  const columns = listColumns(input.field).map((column) => ({ ...column, numeric: column.type === "number" }));
  const text = (column: ListColumn, value: unknown): string => {
    if (value === null || value === undefined || value === "") return "—";
    const config = column.config ?? {};
    if (column.type === "number") return compactNumber(value, config, input.locale) ?? String(value);
    if (column.type === "date") return compactDate(value, { timeZone: input.timeZone }, input.locale, input.now) ?? String(value);
    if (column.type === "boolean") return value === true ? "✓" : "—";
    if (column.type === "select") {
      const ids = Array.isArray(value) ? value : [value];
      const labels = new Map(choiceOptions({ ...input.field, config } as GridField).map((option) => [option.id, option.label]));
      return ids.map((id) => labels.get(String(id)) ?? String(id)).join(", ");
    }
    return typeof value === "string" || typeof value === "number" ? String(value) : "…";
  };
  /**
   * The list's total: the sum of its last amount column (a number in a currency, such as a line total). Other numbers
   * (a quantity, a unit price) do not add up to anything a person reads as the whole.
   */
  const totalColumn = [...columns]
    .reverse()
    .find((each) => each.type === "number" && typeof each.config?.unit === "string" && CURRENCY.test(each.config.unit.trim()));
  const sum = totalColumn ? columnSum(rows, totalColumn.id) : undefined;
  const total =
    totalColumn && sum !== undefined && rows.length > 0
      ? (compactNumber(sum, totalColumn.config ?? {}, input.locale) ?? String(sum))
      : undefined;
  return { rows, columns, text, total };
};
