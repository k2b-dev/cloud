import { labelOf, type ViewTable } from "../record-values";
import type { RecordsWords } from "../records-messages";

/**
 * What a write did, in one sentence after the person's name, the same beside the record and in its whole history:
 * "hat Rechnung angelegt", "hat Datum und Bestellnummer geändert" (the fields in the table's order; a column of a field
 * removed since keeps its name; past `CHANGED_SHOWN` the rest is counted), "hat Rechnung finalisiert", "hat Rechnung gelöscht".
 */
export const historyDeed = (
  t: RecordsWords,
  locale: string,
  table: ViewTable,
  change: { op: "insert" | "update" | "delete"; finalised: boolean; changed: readonly string[]; more: number },
) => {
  if (change.op === "insert") return t.historyCreated({ record: table.recordName });
  if (change.op === "delete") return t.historyDeleted({ record: table.recordName });
  // finalising (draft to final) brings its number and its lock: the write is named by that, not by its columns
  if (change.finalised) return t.historyFinalised({ record: table.recordName });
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
  // a write of many columns names the first and counts the others ("Datum, Bestellnummer und 12 weitere")
  const named = change.more > 0 ? [...labels, t.moreFields({ count: change.more })] : labels;
  return named.length
    ? t.historyChangedFields({ fields: new Intl.ListFormat(locale, { type: "conjunction" }).format(named) })
    : t.historyChanged;
};
