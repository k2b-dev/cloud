/**
 * What a form's `date` and `datetime` fields hold, checked the same in a declaration, in the browser and on the server.
 * A day is a calendar day and never passes through a moment; a day with a time is one moment, whoever reads it.
 */

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MOMENT = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/** Whether the text names a day of the calendar as `YYYY-MM-DD`: no February 30, February 29 only in a leap year. */
export function isFormDay(value: string): boolean {
  const [, year, month, day] = DAY.exec(value)?.map(Number) ?? [];
  if (year === undefined || month === undefined || day === undefined || month < 1 || month > 12) return false;
  // The calendar repeats every 400 years, and `Date.UTC` reads years below 100 as 19xx.
  return day >= 1 && day <= new Date(Date.UTC(2000 + (year % 400), month, 0)).getUTCDate();
}

/** The one form every app receives, `2027-01-15T08:00:00.000Z`, or nothing for a text that is no moment with a zone. */
export function formMoment(value: string): string | undefined {
  const day = MOMENT.exec(value)?.[1];
  if (!day || !isFormDay(day)) return undefined;
  const at = new Date(value);
  if (!Number.isFinite(at.getTime())) return undefined;
  const moment = at.toISOString();
  // An offset can move the first or last day of the calendar into a year with a sign.
  return /^\d{4}-/.test(moment) ? moment : undefined;
}

/** How a date field writes a time: "9:00 AM", or "09:00" where the clock has 24 hours. */
export const formTimeStyle = (locale: string): Intl.DateTimeFormatOptions => ({
  hour: new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hour12 ? "numeric" : "2-digit",
  minute: "2-digit",
});
