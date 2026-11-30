/**
 * One record as an entry of a calendar view (slice 8): the fields "Darstellung › Kalender" chose, read by the server.
 * Begin and end are points in time with their offset; the colour is the colour of the "Farbe nach" choice.
 */
export type CalendarEntry = {
  id: string;
  title: string;
  /** The further fields in one line, such as "Mia Lindqvist · Jonas". */
  meta: string;
  color: string;
  start: string;
  end: string;
  href: string;
};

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
