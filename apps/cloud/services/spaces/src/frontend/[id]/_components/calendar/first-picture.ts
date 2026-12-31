import { type DateContext, dates } from "@k2b/stdlib";
import type { CalendarItem } from "@/contracts";
import { isDateOnlyDeadline } from "@/presentation/deadline";
import { allDayEnd, allDayStart } from "../shared/item-form/date";
import { isCalendarTask } from "./colors";
import { type EntrySpan, spanDays, trimMonth } from "./month-picture";
import {
  type BlockLoadingCalendarView,
  CALENDAR_STEP_WEEKS,
  type CalendarRange,
  calendarWindow,
  isWeeksCalendarView,
  itemsTouching,
} from "./range";
import type { CalendarView } from "./types";

const eventStart = (item: CalendarItem, dateConfig?: DateContext) =>
  item.startsAt ??
  (item.deadline && isDateOnlyDeadline(item.deadline) ? allDayStart(item.deadline, dateConfig) : item.deadline) ??
  dates.today(dateConfig).toISOString();
const eventEnd = (item: CalendarItem, dateConfig?: DateContext) =>
  item.endsAt ??
  (item.deadline && isDateOnlyDeadline(item.deadline) ? allDayEnd(item.deadline, dateConfig) : item.deadline) ??
  eventStart(item, dateConfig);

/** A deadline with a time of day is a moment in every view, so the month names its time before the title (mockup v7). */
const isAllDayCalendarItem = (item: CalendarItem) =>
  item.allDay || (!item.startsAt && (item.deadlineAllDay || (item.deadline !== null && isDateOnlyDeadline(item.deadline))));

/** Where and how long an item stands in the calendar: what the calendar lays out, on the server as in the browser. */
export const calendarEventTimes = (item: CalendarItem, dateConfig?: DateContext) => ({
  start: eventStart(item, dateConfig),
  end: eventEnd(item, dateConfig),
  allDay: isAllDayCalendarItem(item),
  // A deadline is a point in time: the day and week views place it at its hour, the month names that hour on its day.
  display: isCalendarTask(item) ? ("marker" as const) : undefined,
});

/** The calendar's weeks start on Monday unless the date context says otherwise, as the count and the phone agenda read them. */
const weekContext = (dateConfig?: DateContext) => ({ weekStartsOn: 1 as const, ...dateConfig });
const key = (date: Date, dateConfig?: DateContext) => dates.formatDateKey(date, dateConfig);
const midnightAfter = (day: Date, count: number, dateConfig?: DateContext) =>
  dates.addDays(dates.startOfDay(day, dateConfig), count, dateConfig).toISOString();

/**
 * The days the first picture of a step shows, from `first` on when the address names it: a day, a week, two to four
 * weeks, or the six weeks of a month. The phone lists the chosen day below its month, every entry of it.
 */
const shownDays = (
  view: Exclude<BlockLoadingCalendarView, "list">,
  date: Date,
  first: string | undefined,
  dateConfig?: DateContext,
): CalendarRange => {
  const start = first
    ? dates.parseCalendarDate(first, dateConfig)
    : view === "day"
      ? date
      : dates.startOfWeek(view === "month" ? dates.startOfMonth(date, dateConfig) : date, weekContext(dateConfig));
  const days = view === "day" ? 1 : 7 * (isWeeksCalendarView(view) ? CALENDAR_STEP_WEEKS[view] : view === "week" ? 1 : 6);
  return { from: midnightAfter(start, 0, dateConfig), to: midnightAfter(start, days, dateConfig) };
};

/** The days in the picture a calendar opens with, before it can say so itself; `loaded` are those of a year or a list. */
export const openingDays = (
  { step, date, from }: { step: CalendarView; date: string; from?: string },
  loaded: CalendarRange,
  dateConfig?: DateContext,
): CalendarRange =>
  step === "year" || step === "list" ? loaded : shownDays(step, dates.parseCalendarDate(date, dateConfig), from, dateConfig);

/** The same in milliseconds, which days are counted with. */
const spanOf =
  (dateConfig?: DateContext) =>
  (item: CalendarItem): EntrySpan => {
    const { start, end, allDay } = calendarEventTimes(item, dateConfig);
    return { start: Date.parse(start), end: Date.parse(end), allDay };
  };

/** Days with entries the list's first picture carries, more than a tall window shows. */
const LIST_FIRST_DAYS = 12;
/**
 * The list names only days with entries, so its first picture runs from its date to the end of the twelfth such day. An
 * entry of several days stands once, on the first of them.
 */
const listDays = (items: readonly CalendarItem[], date: Date, dateConfig?: DateContext): CalendarRange => {
  const range = calendarWindow("list", date, dateConfig);
  const days = new Set(items.flatMap((item) => spanDays(spanOf(dateConfig)(item), range, dateConfig).slice(0, 1)));
  const last = [...days].sort()[LIST_FIRST_DAYS - 1];
  return last ? { from: range.from, to: midnightAfter(dates.parseCalendarDate(last, dateConfig), 1, dateConfig) } : range;
};

export type FirstPicture = {
  items: CalendarItem[];
  /** The days `items` cover. The days around them were not read out. */
  range: CalendarRange;
  omittedByDay?: Record<string, number>;
};

/**
 * What a step's first HTML carries (#4487): only the entries of the days it shows, and of a crowded day in the month
 * only those its cell can draw, with the rest counted per day for "+n more". The browser reads what is around them once
 * it took over.
 */
export const planFirstPicture = (
  items: readonly CalendarItem[],
  view: CalendarView,
  date: Date,
  options: { loaded: CalendarRange; first?: string; dateConfig?: DateContext },
): FirstPicture => {
  const { dateConfig } = options;
  if (view === "year") return { items: [...items], range: options.loaded };
  const range =
    view === "list"
      ? listDays(items, options.first ? dates.parseCalendarDate(options.first, dateConfig) : date, dateConfig)
      : shownDays(view, date, options.first, dateConfig);
  const visible = items.filter(itemsTouching(range, dateConfig));
  if (view !== "month") return { items: visible, range };

  return { range, ...trimMonth({ items: visible, span: spanOf(dateConfig), range, chosen: key(date, dateConfig), dateConfig }) };
};
