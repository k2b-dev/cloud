import { type DateContext, dates } from "@k2b/stdlib";
import type { CalendarItem } from "@/contracts";
import { isDateOnlyDeadline } from "@/presentation/deadline";
import { allDayStart } from "../shared/item-form/date";
import type { CalendarView } from "./types";

/** Waking hours of the day and week views: a day starts at 06:00, and the night after 22:00 belongs to it. */
export const CALENDAR_DAY_HOURS = [6, 22] as const;
/** The widest range the scrolling views hold, as one year view does; past it they stop loading. */
export const CALENDAR_MAX_DAYS = 366;

/** Instants of local midnights: the first loaded day and the day after the last one. */
export type CalendarRange = { from: string; to: string };

/** The weeks the steps between a week and a month show, the week of their date on top. */
export const CALENDAR_STEP_WEEKS = { "2weeks": 2, "3weeks": 3, "4weeks": 4 } as const;
export const isWeeksCalendarView = (view: CalendarView): view is keyof typeof CALENDAR_STEP_WEEKS => view in CALENDAR_STEP_WEEKS;

/** Every view but the year loads its days in blocks as the reader scrolls. Timed-day policy remains day/week only. */
export type BlockLoadingCalendarView = Exclude<CalendarView, "year">;
export const isBlockLoadingCalendarView = (view: CalendarView): view is BlockLoadingCalendarView => view !== "year";

/** Eight weeks: what the list loads at once. */
const LONG_BLOCK_DAYS = 56;

const midnight = (date: Date, days: number, dateConfig?: DateContext) =>
  dates.addDays(dates.startOfDay(date, dateConfig), days, dateConfig).toISOString();

/**
 * The days the first snapshot of a day or week view loads around its date: a week before and three after the day, or
 * the week before and the two after the week. The month loads five weeks before its first week and eleven from it on, and
 * two to four weeks the same around the week of their date. The list only looks ahead, one block from its date.
 */
export const calendarWindow = (view: BlockLoadingCalendarView, date: Date, dateConfig?: DateContext): CalendarRange => {
  if (view === "day") return { from: midnight(date, -7, dateConfig), to: midnight(date, 22, dateConfig) };
  if (view === "list") return { from: midnight(date, 0, dateConfig), to: midnight(date, LONG_BLOCK_DAYS, dateConfig) };
  if (view !== "week") {
    const start = dates.startOfWeek(view === "month" ? dates.startOfMonth(date, dateConfig) : date, dateConfig);
    return { from: midnight(start, -35, dateConfig), to: midnight(start, 77, dateConfig) };
  }
  const start = dates.startOfWeek(date, dateConfig);
  return { from: midnight(start, -7, dateConfig), to: midnight(start, 14, dateConfig) };
};

/** Local midnight of a day, `YYYY-MM-DD`, as an instant. */
export const instantOfDay = (key: string, dateConfig?: DateContext): string => dates.parseCalendarDate(key, dateConfig).toISOString();

/**
 * The days the calendar opens with when its picture begins on another day than the one its date belongs to, such as a
 * month someone rolled on by three weeks.
 */
export const calendarWindowFrom = (view: BlockLoadingCalendarView, first: string, dateConfig?: DateContext): CalendarRange =>
  calendarWindow(view === "month" ? "4weeks" : view, dates.parseCalendarDate(first, dateConfig), dateConfig);

/** The instant a day of the day and week views starts: its start hour on the wall clock, also on a clock change. */
const dayStart = (key: string, dateConfig?: DateContext): number => {
  const wall = `${key}T${String(CALENDAR_DAY_HOURS[0]).padStart(2, "0")}:00`;
  return dateConfig?.timeZone
    ? Date.parse(dates.zonedDateTimeToInstant(wall, dateConfig.timeZone, { disambiguation: "compatible" }))
    : new Date(wall).getTime();
};

/**
 * The end of what a day or week view loads for its days: the night after the last day belongs to it, so items up to
 * the start hour of the day after `to` count, on the wall clock.
 */
export const calendarItemsEnd = (to: string, dateConfig?: DateContext): string =>
  new Date(dayStart(dates.formatDateKey(new Date(to), dateConfig), dateConfig)).toISOString();

/**
 * Whether the calendar query placed an item in the range: events overlap it, tasks are due inside it, and the night after
 * its last day counts, as the server loads it. The range is read once for many items.
 */
export const itemsTouching = (range: CalendarRange, dateConfig?: DateContext): ((item: CalendarItem) => boolean) => {
  const from = Date.parse(range.from);
  const to = Date.parse(calendarItemsEnd(range.to, dateConfig));
  return (item) => {
    if (item.startsAt && item.endsAt && Date.parse(item.startsAt) < to && Date.parse(item.endsAt) > from) return true;
    if (!item.deadline) return false;
    const due = Date.parse(isDateOnlyDeadline(item.deadline) ? allDayStart(item.deadline, dateConfig) : item.deadline);
    return due >= from && due < to;
  };
};

/**
 * Adds freshly loaded items to the loaded days: they replace every item the fresh query covered, items of other days
 * stay, and the range grows to cover both.
 */
export const mergeCalendarItems = (
  current: CalendarRange & { items: CalendarItem[] },
  incoming: CalendarRange & { items: CalendarItem[] },
  dateConfig?: DateContext,
): CalendarRange & { items: CalendarItem[] } => {
  const fresh = new Set(incoming.items.map((item) => item.id));
  const covered = itemsTouching(incoming, dateConfig);
  const kept = current.items.filter((item) => !fresh.has(item.id) && !covered(item));
  return {
    from: Date.parse(incoming.from) < Date.parse(current.from) ? incoming.from : current.from,
    to: Date.parse(incoming.to) > Date.parse(current.to) ? incoming.to : current.to,
    items: [...kept, ...incoming.items],
  };
};
