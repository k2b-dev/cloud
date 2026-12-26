import { type DateContext, dates } from "@k2b/stdlib";
import { planCalendarSnapshot } from "@k2b/ui";
import {
  type CalendarRange,
  type CalendarSourceRead,
  type CloudCalendarView,
  eventTimes,
  itemKey,
  type ShownCalendarItem,
  shiftDateKey,
} from "./calendar-model";

export type CloudFirstPicture<T> = { items: T[]; omittedByDay?: Record<string, number> };

/**
 * What the month's first HTML carries (#6092): of a crowded day only the entries its cell can draw at any height, with
 * the rest counted per day for "+N". The browser reads those days again once it took over. The day, the week and the
 * list draw everything they read, and two to four weeks have taller cells, so they stay whole. `keep` stays in the
 * picture whatever its cell draws, such as the entry the status row names; its days then count it no more.
 */
export const planCloudFirstPicture = <T extends ShownCalendarItem>(
  items: readonly T[],
  view: CloudCalendarView,
  date: string,
  range: CalendarRange,
  dateConfig?: DateContext,
  keep: readonly T[] = [],
): CloudFirstPicture<T> => {
  if (view !== "month") return { items: [...items] };
  const plan = planCalendarSnapshot({
    view: "month",
    date,
    range,
    dateConfig,
    events: items.map((item) => ({ id: itemKey(item), title: "", ...eventTimes(item) })),
  });
  const shown = new Set(plan.shownIds);
  const drawn = items.filter((item) => shown.has(itemKey(item)));
  for (const item of keep) shown.add(itemKey(item));
  const carried = items.filter((item) => shown.has(itemKey(item)));
  const omittedByDay = remainingOmitted(plan.omittedByDay, drawn, carried, () => true, dateConfig);
  return { items: carried, ...(omittedByDay ? { omittedByDay } : {}) };
};

/**
 * Entries of apps the server did not read in full stay whole: the browser does not take them out of "+N" when it reads
 * their app again, so a cut there would be counted twice.
 */
export const unplannedItems = <T extends ShownCalendarItem>(items: readonly T[], reads: readonly CalendarSourceRead[]): T[] => {
  const planned = new Set(reads.filter((read) => read.state === "ok" || read.state === "truncated").map((read) => read.appId));
  return items.filter((item) => !planned.has(item.appId));
};

const dayKey = (value: string, dateConfig?: DateContext) =>
  value.length === 10 ? value : dates.formatDateKey(new Date(value), dateConfig);

/** The first and the last day an item stands on in the month, as the shared calendar places it. */
export const itemDays = (item: ShownCalendarItem, dateConfig?: DateContext): { first: string; last: string } => {
  const { start, end, allDay } = eventTimes(item);
  const first = dayKey(start, dateConfig);
  if (allDay) {
    const last = shiftDateKey(dayKey(end, dateConfig), -1);
    return { first, last: last > first ? last : first };
  }
  const to = Date.parse(end);
  if (!(to > Date.parse(start))) return { first, last: first };
  // a range that stops exactly at a midnight ends the day before it
  const last =
    to === dates.startOfDay(new Date(to), dateConfig).getTime()
      ? dayKey(new Date(to - 1).toISOString(), dateConfig)
      : dayKey(end, dateConfig);
  return { first, last: last > first ? last : first };
};

/** The days a first picture left entries out on, as one range to read again. */
export const omittedRange = (omittedByDay: Record<string, number>, dateConfig?: DateContext): CalendarRange | null => {
  const keys = Object.keys(omittedByDay).sort();
  const first = keys[0];
  const last = keys.at(-1);
  if (!first || !last) return null;
  return {
    from: dates.parseCalendarDate(first, dateConfig).toISOString(),
    to: dates.parseCalendarDate(shiftDateKey(last, 1), dateConfig).toISOString(),
  };
};

/**
 * What is still left out after a read brought entries in: every entry that arrived from a calendar the first picture
 * was cut from takes itself out of the count of each day it stands on. `undefined` once nothing is left out.
 */
export const remainingOmitted = (
  omittedByDay: Record<string, number>,
  before: readonly ShownCalendarItem[],
  after: readonly ShownCalendarItem[],
  counted: (item: ShownCalendarItem) => boolean,
  dateConfig?: DateContext,
): Record<string, number> | undefined => {
  const known = new Set(before.map(itemKey));
  const left = { ...omittedByDay };
  for (const item of after) {
    if (known.has(itemKey(item)) || !counted(item)) continue;
    const { first, last } = itemDays(item, dateConfig);
    for (const day of Object.keys(left)) {
      if (day < first || day > last) continue;
      const count = (left[day] ?? 0) - 1;
      if (count > 0) left[day] = count;
      else delete left[day];
    }
  }
  return Object.keys(left).length > 0 ? left : undefined;
};
