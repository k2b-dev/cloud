import type { V2Words } from "./messages";
import type { Field, FieldType, ListColumn } from "./model";

/** The symbol of each field type (Tabler names), as the field list, the type picker and the record show it. */
export const FIELD_ICONS: Record<FieldType, string> = {
  text: "letter-case",
  longtext: "align-left",
  boolean: "circle-check",
  select: "select",
  integer: "number",
  decimal: "decimal",
  money: "currency-euro",
  sequence: "hash",
  date: "calendar",
  reference: "link",
  person: "users",
  app: "apps",
  file: "paperclip",
  list: "list-details",
  formula: "math-function",
  sum: "sum",
};

/** A part of a field's description; `mono` for a format the person types as it stands ("RE-2026-#####"). */
export type Words = { text: string; mono?: boolean }[];

const currencyDigits = (currency: string) =>
  new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;

/** Joins the parts of a description with " · ". */
const joined = (parts: (string | Words | undefined)[]): Words => {
  const out: Words = [];
  for (const part of parts) {
    if (part === undefined) continue;
    if (out.length > 0) out.push({ text: " · " });
    if (typeof part === "string") out.push({ text: part });
    else out.push(...part);
  }
  return out;
};

/** A field's type in a few words, as the list of fields shows it: "Laufende Nummer · Format RE-2026-#####". */
export const describeField = (field: Field, t: V2Words): Words => {
  const type = t.type(field.type);
  switch (field.type) {
    case "text":
      return joined([type, field.maxLength ? t.upTo({ count: field.maxLength }) : undefined]);
    case "select":
      return joined([type, t.options({ count: field.options.length })]);
    case "decimal":
      return joined([type, t.digits({ count: field.scale }), field.unit]);
    case "money":
      return joined([
        type,
        field.currency,
        field.scale !== undefined && field.scale !== currencyDigits(field.currency) ? t.digits({ count: field.scale }) : undefined,
      ]);
    case "sequence":
      return joined([type, [{ text: `${t.format} ` }, { text: field.format, mono: true }]]);
    case "date":
      return joined([type, field.time ? t.withTime : undefined]);
    case "reference":
      return joined([type, field.table]);
    case "person":
      return joined([type, field.multiple ? t.several : undefined]);
    case "app":
      return joined([type, field.app]);
    case "list":
      return joined([type, t.columns({ count: field.columns.length }), t.upToRows({ count: field.maxItems })]);
    case "formula":
      return joined([type, field.expression, t.type(field.result.type), field.result.type === "money" ? field.result.currency : undefined]);
    case "sum":
      return joined([type, `${field.from} › ${field.of}`]);
    default:
      return joined([type]);
  }
};

/** A list column's type in a few words, as the column table of a list field shows it: "Geld · EUR · 4 Stellen". */
export const describeColumn = (column: ListColumn, t: V2Words): string => {
  const parts: (string | undefined)[] = [t.type(column.type === "formula" ? "formula" : column.type)];
  if (column.type === "text" && column.required) parts.push(t.required);
  if (column.type === "decimal") parts.push(t.digits({ count: column.scale }), column.unit);
  if (column.type === "money")
    parts.push(column.currency, column.scale !== currencyDigits(column.currency) ? t.digits({ count: column.scale }) : undefined);
  return parts.filter((part) => part !== undefined).join(" · ");
};
