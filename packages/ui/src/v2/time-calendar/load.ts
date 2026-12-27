import { type Day, dayOfKey, firstOfMonth, keyOfDay, monthOfDay } from "./days";
import type { ViewName } from "./steps";
import type { TimeCalendarLoad, TimeCalendarRange } from "./types";

/** Days, `to` exclusive. */
export type DayRange = { readonly from: Day; readonly to: Day };

export const rangeKeys = ({ from, to }: DayRange): TimeCalendarRange => ({ from: keyOfDay(from), to: keyOfDay(to) });

/** What to have ready around the picture, so that rolling on finds it there. */
export const stockAround = (view: ViewName, { from, to }: DayRange): DayRange => {
  switch (view) {
    case "hours":
      return { from: from - 14, to: to + 14 };
    case "weeks":
    case "phone":
      return { from: from - 35, to: Math.max(to, from + 77) };
    default:
      return { from, to };
  }
};

/** The days whose requests stay open: the stock, and beside a year the ones it asks for once it is complete. */
export const keptAround = (view: ViewName, shown: DayRange): DayRange =>
  view === "year"
    ? { from: firstOfMonth(monthOfDay(shown.from) - 12), to: firstOfMonth(monthOfDay(shown.to) + 12) }
    : stockAround(view, shown);

type State = "loaded" | "loading" | "failed" | undefined;

/** The state of each day; without `load` everything there is, is there. Days that are loading have not failed yet. */
export const loadedStates = (load: readonly TimeCalendarLoad[] | undefined): ((day: Day) => State) => {
  if (!load) return () => "loaded";
  const ranges = load.map(({ from, to, state }) => ({ from: dayOfKey(from), to: dayOfKey(to), state }));
  return (day) => {
    let found: State;
    for (const range of ranges) {
      if (day < range.from || day >= range.to) continue;
      if (range.state === "loaded") return "loaded";
      if (range.state === "loading" || !found) found = range.state;
    }
    return found;
  };
};

/** The state of a whole picture: one failed day is enough to say so, then one that is still loading. */
export const stateOfRange = (stateOf: (day: Day) => State, { from, to }: DayRange): "loaded" | "loading" | "failed" | "unknown" => {
  let state: "loaded" | "loading" | "unknown" = "loaded";
  for (let day = from; day < to; day++) {
    const now = stateOf(day);
    if (now === "failed") return "failed";
    if (now === "loading") state = "loading";
    else if (!now && state === "loaded") state = "unknown";
  }
  return state;
};

/**
 * The days nobody has asked for yet, in as few ranges as possible, with `again` also those that failed. A range may go
 * over days that are there, but never over days on their way: they would come twice, and the older answer could be last.
 */
export const missingIn = (stateOf: (day: Day) => State, { from, to }: DayRange, again = false): DayRange[] => {
  const missing: { from: Day; to: Day }[] = [];
  let open: { from: Day; to: Day } | undefined;
  for (let day = from; day < to; day++) {
    const state = stateOf(day);
    if (!state || (again && state === "failed")) {
      if (!open) {
        open = { from: day, to: day };
        missing.push(open);
      }
      open.to = day + 1;
    } else if (state !== "loaded") open = undefined;
  }
  return missing;
};

/** Every day has arrived or failed. */
export const isSettled = (stateOf: (day: Day) => State, range: DayRange): boolean => {
  for (let day = range.from; day < range.to; day++) if (stateOf(day) !== "loaded" && stateOf(day) !== "failed") return false;
  return true;
};

export const overlaps = (a: DayRange, b: DayRange): boolean => a.from < b.to && b.from < a.to;
