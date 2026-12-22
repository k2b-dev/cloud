import type { ActivityEntry } from "@k2b/ui/v2";
import type { V2RecordChange } from "../../../v2/record-views";
import { recordChangeTitle } from "../record-change-title";
import { dateText, labelOf, personName, type ValueWords, type ViewTable } from "../record-values";
import type { RecordsWords } from "../records-messages";

/** Show changed fields in table order. A field removed since the write keeps its name. */
const historyDeed = (
  t: RecordsWords,
  locale: string,
  table: ViewTable,
  change: { op: "insert" | "update" | "delete"; finalised: boolean; changed: readonly string[]; more: number },
) => {
  if (change.op !== "update") return recordChangeTitle(locale, change.op, table.recordName);
  // finalising (draft to final) brings its number and its lock: the write is named by that, not by its columns
  if (change.finalised) return recordChangeTitle(locale, "finalise", table.recordName);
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
    ? recordChangeTitle(locale, "update", new Intl.ListFormat(locale, { type: "conjunction" }).format(named))
    : t.historyChanged;
};

/** The summary and the paged dialog use the same actor labels, including deleted accounts. */
export function recordActivity(
  change: V2RecordChange,
  table: ViewTable,
  t: RecordsWords,
  { locale, timeZone, people }: Pick<ValueWords, "locale" | "timeZone" | "people">,
): ActivityEntry {
  const actor = personName(change.by, { people, deletedPerson: t.deletedPerson, deletedGroup: t.deletedGroup });
  return {
    id: String(change.id),
    ...(people[change.by]?.kind === "code" ? { actor: null, icon: "code", iconLabel: actor } : { actor, person: { name: actor } }),
    text: historyDeed(t, locale, table, change),
    at: change.at,
    time: dateText(change.at, locale, true, timeZone),
  };
}
