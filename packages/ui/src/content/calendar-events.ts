import { dates as calendar, type DateContext } from "@k2b/stdlib";
import type { CalendarEvent } from "./Calendar";
import type { DayEntry } from "./calendar-days";

/** One piece of an event in one day, with the times of the whole event. */
export type NormalizedEvent = CalendarEvent & {
  startDate: Date;
  endDate: Date;
  dayKey: string;
  sourceStartDate: Date;
  sourceEndDate: Date;
  /**
   * A moment, such as a deadline: its end is no later than its start. It still takes an hour's room on a day, but
   * its label names one time.
   */
  moment?: true;
};

const dateOnlyPattern = /^\d{4}-\d{2}-\d{2}$/;

export const parseDate = (value: Date | string, context?: DateContext): Date => {
  if (value instanceof Date) return new Date(value);
  if (dateOnlyPattern.test(value)) return calendar.parseCalendarDate(value, context);
  const normalized = value.includes("T") ? value : value.replace(" ", "T");
  const parsed = new Date(normalized);
  if (!Number.isNaN(parsed.getTime())) return parsed;
  const [year, month = "1", day = "1"] = value.split("-");
  return new Date(Number(year), Number(month) - 1, Number(day), 12);
};

export const validDate = (value: Date): boolean => !Number.isNaN(value.getTime());

export const normalizeEvents = (events: readonly CalendarEvent[], context?: DateContext): NormalizedEvent[] =>
  events.flatMap((event) => {
    const startDate = parseDate(event.start, context);
    if (!validDate(startDate)) return [];
    const parsedEnd = event.end ? parseDate(event.end, context) : null;
    const endDate = parsedEnd && validDate(parsedEnd) ? parsedEnd : new Date(startDate.getTime() + 60 * 60 * 1000);
    const duration = Math.max(60 * 60 * 1000, endDate.getTime() - startDate.getTime());
    const rangeEnd = endDate > startDate ? endDate : new Date(startDate.getTime() + duration);
    // The last moment the entry covers decides its last day (#1007): an entry without a real end (a deadline, or no end)
    // stays on the day it starts even when its hour of room runs past midnight, and a range that stops exactly at a
    // midnight ends the day before it, as an all-day range always did.
    const realEnd = parsedEnd !== null && validDate(parsedEnd) && parsedEnd > startDate;
    const lastMoment = !realEnd
      ? startDate
      : rangeEnd.getTime() === calendar.startOfDay(rangeEnd, context).getTime()
        ? new Date(rangeEnd.getTime() - 1)
        : rangeEnd;
    const startKey = calendar.formatDateKey(startDate, context);
    const endKey = calendar.formatDateKey(lastMoment, context);
    if (!event.allDay && startKey === endKey) {
      const moment = parsedEnd !== null && validDate(parsedEnd) && parsedEnd.getTime() <= startDate.getTime();
      return [
        {
          ...event,
          startDate,
          endDate: rangeEnd,
          sourceStartDate: startDate,
          sourceEndDate: rangeEnd,
          dayKey: startKey,
          ...(moment ? { moment: true as const } : {}),
        },
      ];
    }
    const lastDay = calendar.startOfDay(lastMoment, context);
    const days: NormalizedEvent[] = [];
    for (let day = calendar.startOfDay(startDate, context); day <= lastDay; day = calendar.addDays(day, 1, context)) {
      const segmentStart =
        day.getTime() === calendar.startOfDay(startDate, context).getTime() ? startDate : calendar.startOfDay(day, context);
      const segmentEnd = day.getTime() === calendar.startOfDay(rangeEnd, context).getTime() ? rangeEnd : calendar.endOfDay(day, context);
      days.push({
        ...event,
        startDate: segmentStart,
        endDate: segmentEnd,
        sourceStartDate: startDate,
        sourceEndDate: rangeEnd,
        dayKey: calendar.formatDateKey(day, context),
        allDay: event.allDay,
      });
    }
    return days;
  });

/** One entry of the month grid: its whole range, and the days it covers as `YYYY-MM-DD` keys. */
export type MonthItem = {
  /** Identifies the entry across the week rows it spans. */
  key: string;
  event: NormalizedEvent;
  firstKey: string;
  lastKey: string;
  /** All-day and multi-day entries are bars; the others stack in their day. */
  bar: boolean;
  /** Pieces of the entry per day, for the day list. */
  days: Map<string, NormalizedEvent>;
};

/** Groups the per-day pieces of the events back into one entry each: bars first, then the others by time. */
export const monthItems = (events: NormalizedEvent[]): MonthItem[] => {
  const items = new Map<string, MonthItem>();
  for (const piece of events) {
    const key = `${piece.id}\u0000${piece.sourceStartDate.getTime()}`;
    const item = items.get(key);
    if (item) {
      if (piece.dayKey < item.firstKey) item.firstKey = piece.dayKey;
      if (piece.dayKey > item.lastKey) item.lastKey = piece.dayKey;
      item.days.set(piece.dayKey, piece);
      continue;
    }
    items.set(key, {
      key,
      // a moment (a deadline) ends where it starts, so its label names one time, as in the day and the week
      event: { ...piece, startDate: piece.sourceStartDate, endDate: piece.moment ? piece.sourceStartDate : piece.sourceEndDate },
      firstKey: piece.dayKey,
      lastKey: piece.dayKey,
      bar: false,
      days: new Map([[piece.dayKey, piece]]),
    });
  }
  for (const item of items.values())
    item.bar = item.firstKey !== item.lastKey || Boolean(item.event.allDay && item.event.display !== "marker");
  return [...items.values()].sort(
    (left, right) =>
      Number(right.bar) - Number(left.bar) ||
      left.event.sourceStartDate.getTime() - right.event.sourceStartDate.getTime() ||
      left.event.title.localeCompare(right.event.title),
  );
};

/** The same source dates and defaults the day and week timelines read. */
export const timeEntries = (events: readonly CalendarEvent[], context?: DateContext): DayEntry<CalendarEvent>[] => {
  return events.flatMap((event) => {
    const start = parseDate(event.start, context);
    if (!validDate(start)) return [];
    const marker = event.display === "marker";
    const parsedEnd = event.end ? parseDate(event.end, context) : null;
    let end = parsedEnd && validDate(parsedEnd) && parsedEnd > start ? parsedEnd : null;
    if (!end)
      end = event.allDay
        ? calendar.addDays(calendar.startOfDay(start, context), 1, context)
        : marker
          ? start
          : new Date(start.getTime() + 3_600_000);
    return [{ item: event, start, end, allDay: Boolean(event.allDay), marker }];
  });
};
