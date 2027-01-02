import { dates } from "@k2b/stdlib";
import { addDays, isISODate } from "./behavior/dates";
import type { DataColor } from "./palette";

export type CalendarEvent = {
  /** Unique within the calendar. */
  id: string;
  /** A date key, a wall time in the calendar's zone, or an instant (Date or ISO timestamp with offset). */
  start: string | Date;
  /** Exclusive. Without an end the event stays on its starting day. */
  end?: string | Date;
  /**
   * Whether the event lasts all day; defaults to true for a date key. `false` with a date key is an event of that day
   * without a time, such as a delivery or a deadline: the calendar writes neither a time nor "All day".
   */
  allDay?: boolean;
  title: string;
  /** A Tabler name without the ti- prefix. */
  icon?: string;
  /** A name from the v2 data palette. */
  tone?: DataColor;
  /** A real link takes precedence over onEventActivate. */
  href?: string;
};

const instant = (value: string | Date, timeZone: string) => {
  if (value instanceof Date) return value.getTime();
  if (isISODate(value)) return dates.parseCalendarDate(value, { timeZone }).getTime();
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(value)) {
    try {
      return Date.parse(dates.zonedDateTimeToInstant(value, timeZone, { disambiguation: "compatible" }));
    } catch {
      return NaN;
    }
  }
  // Never let Date.parse interpret an offset-free timestamp in the machine's zone.
  return /(?:Z|[+-]\d\d:?\d\d)$/i.test(value) ? Date.parse(value) : NaN;
};

/** `time` is what the calendar writes before the title: "All day", a clock time, or nothing for a day without a time. */
export type CalendarEntry = { event: CalendarEvent; time?: string };

/** Only expand the days the month grid actually shows, even for an event spanning years. */
export function calendarEvents(
  events: readonly CalendarEvent[],
  first: string,
  last: string,
  timeZone: string,
  locale: string,
  allDayText: string,
) {
  const clock = new Intl.DateTimeFormat(locale, { timeZone, hour: "2-digit", minute: "2-digit" });
  const result = new Map<string, CalendarEntry[]>();
  const entries = events.flatMap((event) => {
    const start = instant(event.start, timeZone);
    if (!Number.isFinite(start)) return [];
    const from = dates.formatDateKey(new Date(start), { timeZone });
    const end = event.end === undefined ? start : instant(event.end, timeZone);
    const to = end > start ? dates.formatDateKey(new Date(end - 1), { timeZone }) : from;
    if (from > last || to < first) return [];
    const allDay = event.allDay ?? isISODate(event.start);
    // The order within a day: all day, then without a time, then with a time.
    const rank = allDay ? 0 : isISODate(event.start) ? 1 : 2;
    const time = rank === 0 ? allDayText : rank === 1 ? undefined : clock.format(start);
    return [{ from, to, start, rank, entry: { event, time } }];
  });
  entries.sort((a, b) => a.rank - b.rank || a.start - b.start);
  for (const { from, to, entry } of entries) {
    for (let day = from < first ? first : from; day <= to && day <= last; day = addDays(day, 1)) {
      const group = result.get(day);
      if (group) group.push(entry);
      else result.set(day, [entry]);
      if (day === last) break;
    }
  }
  return result;
}
