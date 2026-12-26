import { type Day, startOfWeek } from "./days";
import type { Entry, EntryIndex } from "./entries";

/** Days that the list asks for at once, and how far it looks by itself when nothing comes. */
export const LIST_BLOCK = 56;
export const LIST_PATIENCE = 366;

/**
 * The days from `from` until before `to` that have entries, each entry once: on its first day, or on the first day of the
 * list when it began before that.
 */
export const listDays = (index: EntryIndex, from: Day, to: Day): ReadonlyMap<Day, readonly Entry[]> => {
  const days = new Map<Day, Entry[]>();
  for (let week = startOfWeek(from, index.weekStart); week < to; week += 7) {
    for (const entry of index.week(week)) {
      const day = Math.max(entry.first, from);
      if (entry.until < from || day >= to || startOfWeek(day, index.weekStart) !== week) continue;
      const known = days.get(day);
      if (known) known.push(entry);
      else days.set(day, [entry]);
    }
  }
  return new Map([...days].sort(([a], [b]) => a - b));
};
