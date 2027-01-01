// Beside the chat sidebar's model, not in it: the phone app needs only the days (#7431).

const dayFormat = new Map<string, Intl.DateTimeFormat>();
/** `YYYY-MM-DD` of an instant in a time zone. */
export const calendarDay = (iso: string, timeZone: string): string => {
  let format = dayFormat.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    dayFormat.set(timeZone, format);
  }
  return format.format(new Date(iso));
};

const dayNumber = (day: string): number =>
  Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / 86_400_000;

/** Whole calendar days between an instant and `now` in a time zone; 0 for today and for the future. */
export const calendarDaysBefore = (iso: string, now: string, timeZone: string): number =>
  Math.max(0, dayNumber(calendarDay(now, timeZone)) - dayNumber(calendarDay(iso, timeZone)));
