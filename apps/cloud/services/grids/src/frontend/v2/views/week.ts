import type { Table } from "../../../engine/model";
import type { PageQuery } from "../../../engine/page";

/**
 * The week a calendar view shows, as the engine reads it: Monday to Sunday in the person's time zone, bounded on the
 * begin field before any limit applies, and the moments the engine stores (`YYYY-MM-DDTHH:mm:ssZ`, no fractions).
 */

/** A moment as Grids stores it: UTC to the second (`2026-11-30T08:00:00Z`). */
export const momentOf = (date: Date) => `${date.toISOString().slice(0, 19)}Z`;

/** A calendar day some days after `day` (`YYYY-MM-DD`; calendar days, no time zone involved). */
export const shiftDay = (day: string, days: number) => {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/** The week that holds `day`: its Monday and the Monday after it. */
export const weekOf = (day: string) => {
  const date = new Date(`${day}T12:00:00Z`);
  const start = shiftDay(day, -((date.getUTCDay() + 6) % 7));
  return { start, end: shiftDay(start, 6), after: shiftDay(start, 7) };
};

/** How far `timeZone` is ahead of UTC at `at`, in milliseconds. */
const offsetAt = (at: number, timeZone: string) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(new Date(at))
      .map((part) => [part.type, part.value]),
  );
  const wall = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return wall - Math.floor(at / 1000) * 1000;
};

/** The moment a day begins in `timeZone` (midnight there), as Grids stores moments. */
export const dayStart = (day: string, timeZone: string) => {
  const guess = Date.parse(`${day}T00:00:00Z`);
  // twice: the offset at the guess can differ from the offset at midnight itself around a clock change
  const first = guess - offsetAt(guess, timeZone);
  return momentOf(new Date(guess - offsetAt(first, timeZone)));
};

/** The window of a week on the begin field: whole days for a day field, the zone's midnights for a moment field. */
export const weekWindow = (
  table: Table,
  field: string,
  week: { start: string; after: string },
  timeZone: string,
): NonNullable<PageQuery["window"]> => {
  const begin = table.fields.find((entry) => entry.name === field);
  const moments = begin?.type === "date" && !!begin.time;
  return moments
    ? { field, from: dayStart(week.start, timeZone), until: dayStart(week.after, timeZone) }
    : { field, from: week.start, until: week.after };
};
