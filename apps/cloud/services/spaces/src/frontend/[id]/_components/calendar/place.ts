import { type DateContext, dates } from "@k2b/stdlib";
import type { TimeCalendarPlace } from "@k2b/ui/v2";
import { parseCalendarView } from "./filter";
import type { CalendarView } from "./types";

/** The first day in the picture, named only when the picture does not begin where its day belongs. */
const FIRST = "cf";
/** Day and week: the time at the upper edge, in minutes since midnight. */
const MINUTE = "ct";
/** Everything in the address that says where the calendar stands. None of it changes which entries belong to it. */
const PLACE = ["cv", "cd", FIRST, MINUTE] as const;
/** What of it no view of the server needs, beside the step and the day. */
export const CALENDAR_PICTURE_PARAMS = [FIRST, MINUTE] as const;

const dayKey = (value: string | null, dateConfig?: DateContext) =>
  value && /^\d{4}-\d{2}-\d{2}$/.test(value) && dates.formatDateKey(dates.parseCalendarDate(value, dateConfig), dateConfig) === value
    ? value
    : undefined;

/** The first day an address names for the picture, or nothing for a malformed one. */
export const readCalendarFirst = (url: URL, dateConfig?: DateContext) => dayKey(url.searchParams.get(FIRST), dateConfig);

/** Where the calendar stands. `step` is the one the Space was left in, for an address that names none. */
export const readCalendarPlace = (
  url: URL,
  known: { step?: CalendarView; hourHeight?: number },
  dateConfig?: DateContext,
): TimeCalendarPlace => {
  const named = url.searchParams.get("cv");
  const minute = url.searchParams.get(MINUTE);
  const from = readCalendarFirst(url, dateConfig);
  return {
    step: named === null ? (known.step ?? "month") : parseCalendarView(named),
    date: dates.formatDateKey(dates.parseCalendarDate(url.searchParams.get("cd") ?? undefined, dateConfig), dateConfig),
    ...(from && { from }),
    ...(known.hourHeight !== undefined && { hourHeight: known.hourHeight }),
    ...(minute && /^\d{1,4}$/.test(minute) && Number(minute) < 24 * 60 && { minute: Number(minute) }),
  };
};

export const writeCalendarPlace = (url: URL, place: TimeCalendarPlace): void => {
  const written = { cv: place.step, cd: place.date, [FIRST]: place.from, [MINUTE]: place.minute?.toString() };
  for (const [key, value] of Object.entries(written)) {
    if (value === undefined) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
};

/** Takes over from one address where the calendar stands. */
export const copyCalendarPlace = (from: URL, to: URL): void => {
  for (const key of PLACE) {
    const value = from.searchParams.get(key);
    if (value === null) to.searchParams.delete(key);
    else to.searchParams.set(key, value);
  }
};

export const deleteCalendarPlace = (url: URL): void => {
  for (const key of PLACE) url.searchParams.delete(key);
};
