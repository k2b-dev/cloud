import type { Row as Values } from "../../../engine/base";
import { labelOf, type ViewTable } from "../record-values";
import type { RecordsWords } from "../records-messages";

/** Columns every write changes: they say nothing about what a person changed. */
const BOOKKEEPING = new Set(["id", "revision", "created_at", "created_by", "updated_at", "updated_by", "finalised_at", "finalised_by"]);

/** The columns a write changed, from its stored values before and after (the dialog reads them whole). */
export const changedColumns = (before: Values | null, after: Values | null) =>
  !before || !after
    ? []
    : Object.keys(after).filter(
        (name) => !BOOKKEEPING.has(name) && JSON.stringify(before[name] ?? null) !== JSON.stringify(after[name] ?? null),
      );

/**
 * What a write did, in one sentence after the person's name, the same beside the record and in its whole history:
 * "hat Rechnung angelegt", "hat Datum und Bestellnummer geändert" (the fields in the table's order; a column of a field
 * removed since keeps its name), "hat Rechnung finalisiert", "hat Rechnung gelöscht".
 */
export const historyDeed = (
  t: RecordsWords,
  locale: string,
  table: ViewTable,
  change: { op: "insert" | "update" | "delete"; changed: readonly string[] },
) => {
  if (change.op === "insert") return t.historyCreated({ record: table.recordName });
  if (change.op === "delete") return t.historyDeleted({ record: table.recordName });
  // only finalising changes a record's state (draft to final): its number and its lock come with it
  if (change.changed.includes("state")) return t.historyFinalised({ record: table.recordName });
  const order = (name: string) => {
    const at = table.fields.findIndex((field) => field.name === name);
    return at < 0 ? table.fields.length : at;
  };
  const labels = [...change.changed]
    .sort((a, b) => order(a) - order(b))
    .map((name) => {
      const field = table.fields.find((entry) => entry.name === name);
      return field ? labelOf(field) : name;
    });
  return labels.length
    ? t.historyChangedFields({ fields: new Intl.ListFormat(locale, { type: "conjunction" }).format(labels) })
    : t.historyChanged;
};
