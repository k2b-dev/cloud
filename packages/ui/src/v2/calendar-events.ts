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
  /** Defaults to true for a date key. */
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

export type CalendarEntry = { event: CalendarEvent; time?: string };

/** Only expand the days the month grid actually shows, even for an event spanning years. */
export function calendarEvents(events: readonly CalendarEvent[], first: string, last: string, timeZone: string, locale: string) {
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
    const time = allDay ? undefined : clock.format(start);
    return [{ from, to, start, allDay, entry: { event, time } }];
  });
  entries.sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start);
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
