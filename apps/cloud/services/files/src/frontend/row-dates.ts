/** The words around a time that is close: "Today, 09:42". */
export type RowDateWords = { today: (time: string) => string; yesterday: (time: string) => string };

/**
 * How a list writes when an entry changed: today and yesterday with the time, the day alone for what is older. `exact`
 * is the full date and time for the title. One set of formats serves a whole list: making one per row is what makes a
 * long folder slow. Without `dates` (a list outside a request) every date is written in the browser's zone, in full.
 */
export function rowDates(locale: string, dates: { now: string; timeZone: string } | undefined, words: RowDateWords) {
  const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { ...options, timeZone: dates?.timeZone });
  const exact = format({ dateStyle: "long", timeStyle: "short" });
  const day = format(dates ? { day: "numeric", month: "short", year: "numeric" } : { dateStyle: "medium", timeStyle: "short" });
  const time = format({ hour: "2-digit", minute: "2-digit" });
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: dates?.timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  /** The calendar day in the reader's zone, as a number that counts days. */
  const dayNumber = (date: Date) => {
    const values = Object.fromEntries(parts.formatToParts(date).map((part) => [part.type, Number(part.value)]));
    return Date.UTC(values.year!, values.month! - 1, values.day!) / 86_400_000;
  };
  const today = dates ? dayNumber(new Date(dates.now)) : null;
  return (iso: string): { text: string; exact: string } => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return { text: "", exact: "" };
    const ago = today === null ? null : today - dayNumber(date);
    const text = ago === 0 ? words.today(time.format(date)) : ago === 1 ? words.yesterday(time.format(date)) : day.format(date);
    return { text, exact: exact.format(date) };
  };
}
