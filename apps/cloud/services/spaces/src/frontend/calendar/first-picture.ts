import { type DateContext, dates } from "@k2b/stdlib";
import { monthDaysOf, trimMonth } from "../[id]/_components/calendar/month-picture";
import {
  type CalendarRange,
  type CalendarSourceRead,
  type CloudCalendarRoute,
  eventTimes,
  itemKey,
  itemSpan,
  type ShownCalendarItem,
  shiftDateKey,
} from "./calendar-model";

export type CloudFirstPicture<T> = { items: T[]; omittedByDay?: Record<string, number> };

/**
 * What the first HTML carries (#6092): of a crowded month day only the entries its cell can draw, with the rest counted
 * per day for "+n more". The browser reads those days again once it took over. Every other view draws all it read. `keep`
 * stays in the picture whatever its cell draws, such as the entries of an app that was not read in full.
 */
export const planCloudFirstPicture = <T extends ShownCalendarItem>(
  items: readonly T[],
  route: Pick<CloudCalendarRoute, "view" | "date">,
  range: CalendarRange,
  dateConfig?: DateContext,
  keep: readonly T[] = [],
): CloudFirstPicture<T> =>
  route.view === "month"
    ? trimMonth({
        items,
        span: (item) => ({ ...itemSpan(item, dateConfig), allDay: eventTimes(item).allDay }),
        range,
        chosen: route.date,
        keep: new Set(keep),
        dateConfig,
      })
    : { items: [...items] };

/**
 * Entries of apps the server did not read in full stay whole: the browser does not take them out of "+N" when it reads
 * their app again, so a cut there would be counted twice.
 */
export const unplannedItems = <T extends ShownCalendarItem>(items: readonly T[], reads: readonly CalendarSourceRead[]): T[] => {
  const planned = new Set(reads.filter((read) => read.state === "ok" || read.state === "truncated").map((read) => read.appId));
  return items.filter((item) => !planned.has(item.appId));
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
 * was cut from takes itself out of the count of each day the month draws it on. `undefined` once nothing is left out.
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
  const range = omittedRange(omittedByDay, dateConfig);
  if (!range) return undefined;
  for (const item of after) {
    if (known.has(itemKey(item)) || !counted(item)) continue;
    for (const day of monthDaysOf({ ...itemSpan(item, dateConfig), allDay: eventTimes(item).allDay }, range, dateConfig)) {
      if (!(day in left)) continue;
      const count = (left[day] ?? 0) - 1;
      if (count > 0) left[day] = count;
      else delete left[day];
    }
  }
  return Object.keys(left).length > 0 ? left : undefined;
};
