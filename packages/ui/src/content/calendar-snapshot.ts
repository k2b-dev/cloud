import { dates as calendar, type DateContext } from "@k2b/stdlib";
import type { CalendarEvent, CalendarRange } from "./Calendar";
import { addDayKeys, buildDays, type CalendarDayHours, DAY_PHONE_HOUR_PX, planDayBands, WEEK_PHONE_HOUR_PX } from "./calendar-days";
import { monthItems, normalizeEvents, parseDate, timeEntries } from "./calendar-events";
import { fitMonthWeek, layoutMonthWeek, MONTH_MAX_LANES } from "./calendar-month-layout";
import { monthWeekKeys } from "./calendar-month-scroll";

/**
 * Whether an event reaches into the date `day` (`YYYY-MM-DD`) before its start hour. The day and week views draw those
 * hours in the night of the day before, so a day without entries of its own is free from its start hour, not empty.
 */
export const calendarReachesBeforeDay = (
  events: readonly CalendarEvent[],
  day: string,
  dayHours: CalendarDayHours,
  dateConfig?: DateContext,
): boolean => buildDays(day, day, timeEntries(events, dateConfig), dayHours, dateConfig).get(day)?.early ?? false;

export type CalendarSnapshotOptions = {
  events: readonly CalendarEvent[];
  date: Date | string;
  dateConfig?: DateContext;
  timeZone?: string;
  firstDayOfWeek?: 0 | 1;
  /** The visible range, with an exclusive end; otherwise the month, week, or day of `date`. */
  range?: CalendarRange;
} & ({ view: "month" } | { view: "week" | "day"; dayHours: CalendarDayHours });

export type CalendarSnapshot = { shownIds: string[]; omittedByDay: Record<string, number> };

/**
 * Pure, server-safe snapshot of every first-picture height up to MONTH_MAX_LANES including the month's +N lane,
 * or CALENDAR_TIME_MAX_LANES overlapping bands in a day/week timeline with dayHours. Pass events selected by shownIds
 * and omittedByDay to Calendar; loadDay supplies the full list without changing that snapshot. Spans and markers in
 * the time views remain in the snapshot. No viewport, clock, Solid state, or DOM is read.
 */
export const planCalendarSnapshot = (options: CalendarSnapshotOptions): CalendarSnapshot => {
  const context: DateContext = {
    ...options.dateConfig,
    timeZone: options.timeZone ?? options.dateConfig?.timeZone,
    firstDayOfWeek: options.firstDayOfWeek ?? options.dateConfig?.firstDayOfWeek ?? options.dateConfig?.weekStartsOn ?? 1,
  };
  const date = parseDate(options.date, context);
  const keyOf = (value: Date | string) => calendar.formatDateKey(parseDate(value, context), context);
  const shown = new Set<string>();
  const perDay = new Map<string, Set<CalendarEvent>>();
  const include = (key: string, event: CalendarEvent, visible: boolean) => {
    const ids = perDay.get(key) ?? new Set<CalendarEvent>();
    ids.add(event);
    perDay.set(key, ids);
    if (visible) shown.add(event.id);
  };
  if (options.view === "month") {
    const weeks = options.range
      ? monthWeekKeys(keyOf(options.range.from), keyOf(options.range.to), context.firstDayOfWeek ?? 1)
      : calendar.getMonthGrid(Number(keyOf(date).slice(0, 4)), Number(keyOf(date).slice(5, 7)) - 1, context).map((week) => keyOf(week[0]!));
    const entries = monthItems(normalizeEvents(options.events, context));
    for (const first of weeks) {
      const keys = Array.from({ length: 7 }, (_, index) => addDayKeys(first, index));
      const layout = layoutMonthWeek(
        keys,
        entries.map((item) => ({ item, firstKey: item.firstKey, lastKey: item.lastKey, bar: item.bar })),
      );
      // Fitting is not monotone: hiding a high-lane spanning bar can make room for singles in a shorter cell.
      // Keep every entry any supported height can draw, so pruning never changes a responsive month's +N counts.
      const fits = Array.from({ length: MONTH_MAX_LANES }, (_, index) => fitMonthWeek(layout, index + 1));
      for (const bar of layout.bars)
        for (let day = bar.startColumn; day <= bar.endColumn; day++)
          include(
            keys[day]!,
            bar.item.event,
            fits.some((fit) => fit.bars.includes(bar)),
          );
      layout.singles.forEach((items, day) =>
        items.forEach((item) =>
          include(
            keys[day]!,
            item.event,
            fits.some((fit) => fit.cells[day]!.shown.includes(item)),
          ),
        ),
      );
    }
  } else {
    const first = options.range
      ? keyOf(options.range.from)
      : options.view === "day"
        ? keyOf(date)
        : keyOf(calendar.startOfWeek(date, context));
    const last = options.range
      ? keyOf(new Date(Math.max(parseDate(options.range.from, context).getTime(), parseDate(options.range.to, context).getTime() - 1)))
      : addDayKeys(first, options.view === "day" ? 0 : 6);
    const days = buildDays(first, last, timeEntries(options.events, context), options.dayHours, context);
    for (const [key, model] of days) {
      const fit = planDayBands(model, options.dayHours, model.night, options.view === "day" ? DAY_PHONE_HOUR_PX : WEEK_PHONE_HOUR_PX);
      const visible = new Set(fit.shown.map((band) => band.item));
      for (const band of model.bands) include(key, band.item, visible.has(band.item));
      for (const marker of model.markers) include(key, marker.item, true);
      for (const span of model.spans) include(key, span.item, true);
    }
  }
  const omittedByDay: Record<string, number> = {};
  for (const [key, ids] of perDay) {
    const omitted = [...ids].filter((event) => !shown.has(event.id)).length;
    if (omitted) omittedByDay[key] = omitted;
  }
  return { shownIds: [...shown], omittedByDay };
};
