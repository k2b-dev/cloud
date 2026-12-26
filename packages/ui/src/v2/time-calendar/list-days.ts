import { type Day, dayOfKey } from "./days";
import type { Entry, EntryIndex } from "./entries";

/** Days that the list asks for at once, and how far it looks by itself when nothing comes. */
export const LIST_BLOCK = 56;
export const LIST_PATIENCE = 366;

/** The days with entries that the application only counted. */
export const countedDays = (omitted: Readonly<Record<string, number>> = {}): readonly Day[] =>
  Object.entries(omitted).flatMap(([key, count]) => (count > 0 ? [dayOfKey(key)] : []));

/**
 * The days from `from` until before `to` that have entries, each entry once: on its first day, or on the first day of the
 * list when it began before that. A day in `counted` is there also without an entry of its own.
 */
export const listDays = (index: EntryIndex, from: Day, to: Day, counted: readonly Day[] = []): ReadonlyMap<Day, readonly Entry[]> => {
  const days = new Map<Day, Entry[]>();
  for (const entry of index.all) {
    const day = Math.max(entry.first, from);
    if (entry.until < from || day >= to) continue;
    const known = days.get(day);
    if (known) known.push(entry);
    else days.set(day, [entry]);
  }
  for (const day of counted) if (day >= from && day < to && !days.has(day)) days.set(day, []);
  return new Map([...days].sort(([a], [b]) => a - b));
};
