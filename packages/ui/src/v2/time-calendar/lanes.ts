import type { Day } from "./days";
import type { Entry } from "./entries";

/** An entry in a row of days: its columns, its lane from the top, and whether it goes on outside of the row. */
export type Placed = {
  readonly entry: Entry;
  /** First and last column, both included. */
  readonly from: number;
  readonly to: number;
  readonly lane: number;
  readonly before: boolean;
  readonly after: boolean;
};

/** Puts entries into lanes: each takes the first one that is free on all its days. Give them in `entryOrder`. */
export const placeInLanes = (entries: readonly Entry[], start: Day, days = 7): { placed: Placed[]; lanes: number } => {
  const taken: boolean[][] = [];
  const placed: Placed[] = [];
  for (const entry of entries) {
    if (entry.last < start || entry.first >= start + days) continue;
    const from = Math.max(entry.first, start) - start;
    const to = Math.min(entry.last, start + days - 1) - start;
    let lane = 0;
    for (; ; lane++) {
      taken[lane] ??= new Array<boolean>(days).fill(false);
      if (!taken[lane]!.slice(from, to + 1).includes(true)) break;
    }
    taken[lane]!.fill(true, from, to + 1);
    placed.push({ entry, from, to, lane, before: entry.first < start, after: entry.last >= start + days });
  }
  return { placed, lanes: taken.length };
};

/** The lanes do not depend on the height, so a week that is stretched keeps them as long as its entries stay the same. */
const known = new WeakMap<readonly Entry[], { start: Day; days: number; lanes: ReturnType<typeof placeInLanes> }>();
const lanesOf = (entries: readonly Entry[], start: Day, days: number) => {
  let own = known.get(entries);
  if (own?.start !== start || own.days !== days) {
    own = { start, days, lanes: placeInLanes(entries, start, days) };
    known.set(entries, own);
  }
  return own.lanes;
};

export type RowPlan = {
  readonly shown: readonly Placed[];
  /** Entries per column that do not fit, for "+n more". Shown and hidden together are always all. */
  readonly hidden: readonly number[];
  /** The lane of "+n more": the last one that fits. */
  readonly moreLane: number;
};

/**
 * What of a row of days fits into `rows` lanes. When not all of it does, the last lane becomes "+n more" on the days that
 * need it. An entry over several days goes away as a whole, never only on some of them. `omitted` counts entries of a
 * column that the calendar has not received yet.
 */
export const planRow = (entries: readonly Entry[], start: Day, rows: number, days = 7, omitted?: readonly number[]): RowPlan => {
  const { placed } = lanesOf(entries, start, days);
  const crowded = Array.from({ length: days }, (_, column) => (omitted?.[column] ?? 0) > 0);
  const hidden = crowded.map((_, column) => omitted?.[column] ?? 0);
  const away = new Set<Placed>();
  const hide = (item: Placed) => {
    away.add(item);
    for (let column = item.from; column <= item.to; column++) hidden[column]!++;
  };
  for (const item of placed) if (item.lane >= rows) hide(item);
  for (const item of away) crowded.fill(true, item.from, item.to + 1);
  // "+n more" needs the last lane of every such day for itself
  for (const item of placed) if (item.lane === rows - 1 && crowded.slice(item.from, item.to + 1).includes(true)) hide(item);
  return { shown: placed.filter((item) => !away.has(item)), hidden, moreLane: rows - 1 };
};
