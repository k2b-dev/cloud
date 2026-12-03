import type { Row } from "../../../engine/base";
import { compute } from "../../../engine/formula";
import { type Field, type ListField, readTime, type Table } from "../../../engine/model";

/**
 * What the engine computes from a draft, before it is saved: each list row's formulas, each sum of a list column, and
 * each formula over the record's own fields, with the engine's own exact arithmetic (`engine/formula.ts`), so the page
 * shows the numbers the base will store. A value that cannot be computed yet (a row without its amount) stays empty,
 * and the sum of its list leaves it out.
 * A formula over a sum of other tables' records is read by the base; the page shows the stored value for it.
 */
export function previewRow(table: Pick<Table, "fields">, input: Row): Row {
  const row: Row = { ...input };
  // readTime reads only the fields
  const t: Table = { name: "", label: "", fields: table.fields, rules: {} };
  for (const field of table.fields) {
    if (field.type === "list") {
      const items = Array.isArray(row[field.name]) ? (row[field.name] as Row[]) : [];
      row[field.name] = items.map((item) => previewItem(field.fields, item));
    } else if (field.type === "sum") {
      const items = Array.isArray(row[field.list]) ? (row[field.list] as Row[]) : [];
      // a row that cannot be computed yet is no part of the sum until it can (the base refuses it on saving)
      row[field.name] = items.reduce<number>((sum, item) => sum + (typeof item[field.of] === "number" ? (item[field.of] as number) : 0), 0);
    } else if ("formula" in field && field.formula && !readTime(t, field)) {
      row[field.name] = attempt(field, row, table.fields);
    }
  }
  return row;
}

/** One list row with its computed columns. */
export function previewItem(fields: ListField[], input: Row): Row {
  const item: Row = { ...input };
  for (const field of fields) if ("formula" in field && field.formula) item[field.name] = attempt(field, item, fields);
  return item;
}

const attempt = (field: Field | ListField, row: Row, fields: (Field | ListField)[]) => {
  try {
    return compute(field, row, fields);
  } catch {
    return null;
  }
};
