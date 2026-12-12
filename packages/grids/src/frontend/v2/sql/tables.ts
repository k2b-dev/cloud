import { type Field, scaleOf, type Table } from "../../../engine/model";
import type { SqlFieldInfo, SqlTableInfo } from "./model";

const JSON_KINDS = new Set<Field["type"]>(["person", "list", "file", "app"]);

const fieldInfo = (field: Field): SqlFieldInfo => {
  const formula = "formula" in field && !!field.formula;
  const scale = scaleOf(field);
  const currency = "currency" in field ? field.currency : undefined;
  return {
    name: field.name,
    kind: formula ? "formula" : field.type,
    ...(field.type === "reference" ? { target: field.table } : {}),
    ...(scale > 0 ? { scale } : {}),
    ...(currency ? { currency } : {}),
    ...(JSON_KINDS.has(field.type) ? { json: true } : {}),
  };
};

/** The read views of a base as the console lists them: the same columns, in the same order, as `readViewSql`. */
export const sqlTables = (tables: readonly Table[]): SqlTableInfo[] =>
  tables.map((table) => ({
    name: table.name,
    label: table.label,
    fields: [
      { name: "id", kind: "id" },
      ...table.fields.map(fieldInfo),
      ...(table.rules.finalise
        ? [
            { name: "state", kind: "state" as const },
            { name: "finalised_at", kind: "stamp" as const },
            { name: "finalised_by", kind: "stamp" as const },
          ]
        : []),
      ...(["created_at", "created_by", "updated_at", "updated_by", "revision"] as const).map((name) => ({ name, kind: "stamp" as const })),
    ],
  }));
