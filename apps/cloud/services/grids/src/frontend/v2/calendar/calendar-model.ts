import type { CapabilityResourceColor } from "@k2b/cloud/contracts";
import { dataColor } from "@k2b/ui/v2";

/**
 * One record as an entry of a calendar view (slice 8): the fields "Darstellung › Kalender" chose, read by the server.
 * Begin and end are points in time with their offset; the colour is the colour of the "Farbe nach" choice.
 */
export type CalendarEntry = {
  id: string;
  title: string;
  /** The further fields in one line, such as "Mia Lindqvist · Jonas". */
  meta: string;
  /** The colour as hex, for the calendar, which draws hex and lightens it on a dark page itself. */
  color: string;
  /** Its option's palette name, when the colour is one: the legend and the agenda draw its token (`dotColor`). */
  tone?: CapabilityResourceColor;
  /** What the colour stands for, in words, where neither the title nor `meta` says it already. */
  category?: string;
  start: string;
  /** Absent when the table chose no end: the entry is a point in time. */
  end?: string;
  /** A day without a time (a date field without time): the entry stands for the whole day. */
  allDay?: boolean;
  /** The record's revision, which moving the entry names. */
  revision?: number;
  href: string;
};

/** How long an entry without an end stands in the week: one hour, so its title has room. */
export const POINT_MS = 3_600_000;
/** The end an entry is drawn to: its own, else one hour after its start (a day: the day itself). */
export const drawnEnd = (entry: CalendarEntry) => entry.end ?? new Date(Date.parse(entry.start) + POINT_MS).toISOString();

/** The day of an entry in the person's time zone, as `YYYY-MM-DD`. */
export const dayOf = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));

/** The clock time of an entry in the person's time zone, such as "09:00". */
export const clockOf = (iso: string, timeZone: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

/** The entries of a week as days for the phone's day list: each day that has entries, in order, its entries by start. */
export const agendaDays = (entries: readonly CalendarEntry[], timeZone: string) => {
  const days = new Map<string, CalendarEntry[]>();
  for (const entry of [...entries].sort((a, b) => Date.parse(a.start) - Date.parse(b.start))) {
    const day = dayOf(entry.start, timeZone);
    days.set(day, [...(days.get(day) ?? []), entry]);
  }
  return [...days].map(([day, list]) => ({ day, entries: list }));
};

/**
 * The colour of a dot of the legend or the agenda: an option's token (`--k2-data-<name>`), which takes its light step
 * on a dark page, as its chip does; the plain hex otherwise.
 */
export const dotColor = (mark: { color: string; tone?: CapabilityResourceColor }) => (mark.tone ? dataColor(mark.tone) : mark.color);
