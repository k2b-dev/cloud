import { type DateContext, dates } from "@k2b/stdlib";
import { type CalendarEvent, planCalendarSnapshot } from "@k2b/ui";
import type { CalendarItem } from "@/contracts";
import { isDateOnlyDeadline } from "@/presentation/deadline";
import { allDayEnd, allDayStart } from "../shared/item-form/date";
import { isCalendarTask } from "./colors";
import {
  type BlockLoadingCalendarView,
  CALENDAR_STEP_WEEKS,
  type CalendarRange,
  calendarWindow,
  isWeeksCalendarView,
  touchesCalendarRange,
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
 * The days the first picture of a view shows: the day, its week, two to four weeks from its week on, or the six weeks of
 * its month. The phone's agenda of the month lists the chosen day to the end of its week, every entry of them.
 */
const shownDays = (view: Exclude<BlockLoadingCalendarView, "list">, date: Date, dateConfig?: DateContext): CalendarRange => {
  if (view === "day") return { from: midnightAfter(date, 0, dateConfig), to: midnightAfter(date, 1, dateConfig) };
  const first = dates.startOfWeek(view === "month" ? dates.startOfMonth(date, dateConfig) : date, weekContext(dateConfig));
  const weeks = isWeeksCalendarView(view) ? CALENDAR_STEP_WEEKS[view] : view === "week" ? 1 : 6;
  return { from: midnightAfter(first, 0, dateConfig), to: midnightAfter(first, weeks * 7, dateConfig) };
};
const agendaDays = (date: Date, dateConfig?: DateContext): CalendarRange => ({
  from: midnightAfter(date, 0, dateConfig),
  to: midnightAfter(dates.startOfWeek(date, weekContext(dateConfig)), 7, dateConfig),
});

/** The days of `range` an item stands on in the month, from its start to the last moment it covers. */
const monthDays = (item: CalendarItem, range: CalendarRange, dateConfig?: DateContext): string[] => {
  const times = calendarEventTimes(item, dateConfig);
  const start = Date.parse(times.start);
  const end = Date.parse(times.end);
  const last = end > start ? (end === dates.startOfDay(new Date(end), dateConfig).getTime() ? end - 1 : end) : start;
  const days: string[] = [];
  for (let day = dates.startOfDay(new Date(Math.max(start, Date.parse(range.from))), dateConfig); day.getTime() <= last; ) {
    if (day.getTime() >= Date.parse(range.to)) break;
    days.push(key(day, dateConfig));
    day = dates.addDays(day, 1, dateConfig);
  }
  return days;
};

/** Days with entries the list's first picture carries, more than a tall window shows. */
const LIST_FIRST_DAYS = 12;
/**
 * The list names only days with entries, so its first picture runs from its date to the end of the twelfth such day. An
 * entry of several days stands once, on the first of them.
 */
const listDays = (items: readonly CalendarItem[], date: Date, dateConfig?: DateContext): CalendarRange => {
  const range = calendarWindow("list", date, dateConfig);
  const days = new Set(items.flatMap((item) => monthDays(item, range, dateConfig).slice(0, 1)));
  const last = [...days].sort()[LIST_FIRST_DAYS - 1];
  return last ? { from: range.from, to: midnightAfter(dates.parseCalendarDate(last, dateConfig), 1, dateConfig) } : range;
};

export type FirstPicture = { items: CalendarItem[]; omittedByDay?: Record<string, number> };

/**
 * What a view's first HTML carries (#4487): only the entries of the days it shows, and of a crowded day in the month
 * only those its cell can draw, with the rest counted per day for "+N". The browser loads the whole window right after
 * it took over.
 */
export const planFirstPicture = (
  items: readonly CalendarItem[],
  view: CalendarView,
  date: Date,
  dateConfig?: DateContext,
): FirstPicture => {
  if (view === "year") return { items: [...items] };
  const range = view === "list" ? listDays(items, date, dateConfig) : shownDays(view, date, dateConfig);
  const visible = items.filter((item) => touchesCalendarRange(item, range, dateConfig));
  // The day and the week stay whole: their lanes place an overlap's "+N" beside the entries they draw, the cut's at the
  // day's head, so the lanes would narrow once the window is in. The cells of two to four weeks are taller than the
  // month's, which the cut is made for, and the list draws every entry of its days.
  if (view !== "month") return { items: visible };
  const events: CalendarEvent[] = visible.map((item) => ({ id: item.id, title: item.title, ...calendarEventTimes(item, dateConfig) }));
  const plan = planCalendarSnapshot({ view, date, range, events, dateConfig });
  const shown = new Set(plan.shownIds);
  const omittedByDay = { ...plan.omittedByDay };
  const agenda = agendaDays(date, dateConfig);
  for (const item of visible) {
    if (shown.has(item.id) || !touchesCalendarRange(item, agenda, dateConfig)) continue;
    shown.add(item.id);
    for (const day of monthDays(item, range, dateConfig)) {
      const left = (omittedByDay[day] ?? 0) - 1;
      if (left > 0) omittedByDay[day] = left;
      else delete omittedByDay[day];
    }
  }
  return {
    items: visible.filter((item) => shown.has(item.id)),
    ...(Object.keys(omittedByDay).length > 0 ? { omittedByDay } : {}),
  };
};
