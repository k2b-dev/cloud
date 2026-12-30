import { clamp, type Day, firstOfMonth, type Month, monthOfDay, startOfWeek, type WeekStart } from "./days";
import { type ScaleStep, WEEKS_OF } from "./steps";
import type { TimeCalendarStep } from "./types";

/** Heights of the calendar's own parts in px. The head of a phone wraps, so its height is measured instead. */
export const HEAD_HEIGHT = 56;
export const WEEKDAYS_HEIGHT = 28;
export const PHONE_WEEKDAYS_HEIGHT = 26;
/** Room beside the outer days, for a phone on both sides. */
export const EDGE = 20;
export const PHONE_EDGE = 16;

/** Columns in whole px: all days are equally wide, and what is left over goes to the column before them. */
export const columnsOf = (width: number, kind: "weeks" | "hours" | "phone", days = 7): { left: number; column: number } => {
  if (kind === "phone") {
    const column = Math.floor((width - PHONE_EDGE) / 7);
    return { left: Math.round((width - 7 * column) / 2), column };
  }
  const column = Math.max(1, Math.floor((width - EDGE - (kind === "hours" ? 60 : 36)) / days));
  return { left: width - days * column, column };
};

/** The band of weeks at a step: how many show, how high each is, and what is left over, which goes above them. */
export type BandSize = { readonly weeks: number; readonly rowHeight: number; readonly rest: number };

/** `room` is the height under the row with the weekdays. */
export const bandSize = (step: TimeCalendarStep, room: number, phone: boolean): BandSize => {
  if (phone) return { weeks: step === "week" ? 1 : 6, rowHeight: room > 470 ? 46 : 40, rest: 0 };
  const weeks = step === "week" ? 1 : (WEEKS_OF[step] ?? (room / 6 >= 88 ? 6 : room / 5 >= 80 ? 5 : Math.max(1, Math.floor(room / 80))));
  const rowHeight = Math.floor(room / weeks);
  return { weeks, rowHeight, rest: room - weeks * rowHeight };
};

/**
 * Cards instead of rows: when at most three weeks show. A month has rows also where it is so low that no more weeks fit,
 * because the first picture of the server, which does not know the height, draws it that way.
 */
export const showsCards = (rowHeight: number, room: number): boolean =>
  rowHeight * Math.min(3.4, bandSize("month", room, false).weeks - 0.6) >= room;

/** Browsers round a row to 1/64 px; without the same rounding here, the place under the pointer drifts over many rows. */
export const wholeRow = (height: number): number => Math.round(height * 64) / 64;

/** The steps that the band of weeks can show, with their place on the slider. Stretching the rows moves along them. */
export type BandStep = { readonly step: ScaleStep; readonly at: number; readonly weeks: number };

export const bandSteps = (offered: readonly ScaleStep[], room: number, times: boolean): BandStep[] =>
  offered.flatMap((step, at) =>
    WEEKS_OF[step] || step === "month" || (step === "week" && !times) ? [{ step, at, weeks: bandSize(step, room, false).weeks }] : [],
  );

/** The number of weeks at a place of the slider, mixed by its logarithm so that every px of the way feels alike. */
export const weeksAt = (at: number, steps: readonly BandStep[]): number => {
  const [first, last] = [steps[0], steps.at(-1)];
  if (!first || !last) return 1;
  const place = clamp(at, first.at, last.at);
  const next = steps.findIndex((step) => step.at >= place);
  const [low, high] = [steps[Math.max(0, next - 1)]!, steps[next]!];
  if (low === high) return high.weeks;
  return Math.exp(Math.log(low.weeks) + (Math.log(high.weeks) - Math.log(low.weeks)) * ((place - low.at) / (high.at - low.at)));
};

/** The month most of whose days are in the picture, the earlier one of two. */
export const focusMonth = (from: Day, weeks: number): Month => {
  const last = from + 7 * weeks - 1;
  let best = monthOfDay(from);
  let most = 0;
  for (let month = best; month <= monthOfDay(last); month++) {
    const days = Math.min(last + 1, firstOfMonth(month + 1)) - Math.max(from, firstOfMonth(month));
    if (days > most) [best, most] = [month, days];
  }
  return best;
};

/** The one day of these weeks where the Tab key stops: the chosen one, or where the month in focus begins. */
export const tabDayOf = (chosen: Day, { from, weeks }: { from: Day; weeks: number }, wholeMonth: boolean): Day => {
  if (chosen >= from && chosen < from + 7 * weeks) return chosen;
  return wholeMonth ? Math.max(from, firstOfMonth(focusMonth(from, weeks))) : from;
};

/** The first week of the band for a day: its own, or in a month the one of the 1st, unless the day would not show then. */
export const topWeekFor = (day: Day, weeks: number, whole: boolean, weekStart: WeekStart): Day => {
  const own = startOfWeek(day, weekStart);
  return whole && weeks > 1 ? Math.max(startOfWeek(firstOfMonth(monthOfDay(day)), weekStart), own - (weeks - 1) * 7) : own;
};

/**
 * Where the band comes to rest when its rows get another height: the row and the way to it in rows, so that the place that
 * was held keeps still as well as whole weeks allow. `row` is that place in weeks with its fraction, `offset` its px from
 * the upper edge.
 */
export const restingTop = (held: { row: number; offset: number }, size: Pick<BandSize, "weeks" | "rowHeight">) => {
  const top = Math.floor(held.row) - clamp(Math.floor(held.offset / size.rowHeight), 0, size.weeks - 1);
  return { top, lacking: top - (held.row - held.offset / size.rowHeight) };
};

/* ---- Hours ---- */

export const HOUR_HEIGHT = 52;
export const MOST_HOUR_HEIGHT = 168;

/** The least height shows the whole day, but never less than 16 px an hour. `room` is the height under the day heads. */
export const leastHourHeight = (room: number): number => clamp(Math.floor(room / 24), 16, MOST_HOUR_HEIGHT);

/** The height an hour rests at: whole px, and even ones from 60 so that half hours are whole too. */
export const wholeHour = (height: number, least: number): number =>
  clamp(height < 60 ? Math.round(height) : Math.round(height / 2) * 2, least, MOST_HOUR_HEIGHT);

/** The minute at the upper edge when hours open: just before 7, or so that now stands at least 90 px above the lower edge. */
export const openingMinute = (options: { today: boolean; minute: number; room: number; hourHeight: number }): number => {
  const morning = 7 * 60 - 14;
  const latest = Math.max(0, 1440 - (options.room / options.hourHeight) * 60);
  const wanted = options.today ? Math.max(morning, options.minute - ((options.room - 90) / options.hourHeight) * 60) : morning;
  return clamp(wanted, 0, latest);
};
