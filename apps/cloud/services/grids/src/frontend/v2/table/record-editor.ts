import type { TableEditor, TableSaveResult } from "@k2b/ui/v2";
import type { Row } from "../../../engine/base";
import { type Field, scaleOf } from "../../../engine/model";
import { computed, labelOf, unitsOf } from "../record-values";
import type { RecordsWords } from "../records-messages";

export type CellWrite = (row: Row, field: Field, value: string | number | boolean | null, signal: AbortSignal) => Promise<TableSaveResult>;

/** Only fields whose full value the shared editor can represent. References, users and
 * timestamps still use their complete pickers on the record page. */
export function recordEditor(field: Field, t: RecordsWords, locale: string, write: CellWrite): TableEditor<Row> | undefined {
  if (computed(field)) return;
  const name = field.name;
  const text = (row: Row) => (typeof row[name] === "string" ? row[name] : "");
  const save = (row: Row, value: string, { signal }: { signal: AbortSignal }) => write(row, field, value === "" ? null : value, signal);
  const required = () => t.requiredMissing({ field: labelOf(field) });
  const validate = (value: string) => (field.required && !value ? required() : undefined);
  const blank = { value: "", label: "–" };
  switch (field.type) {
    case "text":
      return {
        input: "text",
        value: text,
        save,
        validate: (value) =>
          validate(value) ??
          (field.maxLength !== undefined && [...value].length > field.maxLength ? t.valueRefused({ field: labelOf(field) }) : undefined),
      };
    case "date":
      if (field.time) return;
      return { input: "date", clearable: !field.required, value: text, validate, save };
    case "select":
      return {
        input: "select",
        value: text,
        validate,
        save,
        options: [...(field.required ? [] : [blank]), ...field.options.filter(Boolean).map((option) => ({ value: option, label: option }))],
      };
    case "boolean":
      return {
        input: "select",
        options: [...(field.required ? [] : [blank]), { value: "true", label: t.yes }, { value: "false", label: t.no }],
        value: (row) => (typeof row[name] === "boolean" ? String(row[name]) : ""),
        validate,
        save: (row, value, { signal }) => write(row, field, value === "" ? null : value === "true", signal),
      };
    case "integer":
    case "decimal":
    case "money": {
      const units = unitsOf(field, locale);
      return {
        input: "number",
        nullable: true,
        scale: field.type === "integer" ? 0 : scaleOf(field),
        unit: units[1] ?? units[0],
        value: (row) => (typeof row[name] === "number" ? row[name] : null),
        validate: (value) => (value === null && field.required ? required() : undefined),
        save: (row, value, { signal }) => write(row, field, value, signal),
      };
    }
  }
}
