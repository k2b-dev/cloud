import { addMonths, columnOf, type Day, firstOfMonth, monthLength, monthOfDay, partsOfDay, startOfWeek, type WeekStart } from "./days";
import { focusMonth, topWeekFor } from "./measures";
import { type ViewName, viewOf, WEEKS_OF } from "./steps";
import type { TimeCalendarStep } from "./types";

/** The kind of picture a step shows, without where it stands. */
export type Lens = {
  readonly view: ViewName;
  readonly step: TimeCalendarStep;
  /** Weeks of the band, also of the small month of a phone. */
  readonly weeks: number;
  readonly weekStart: WeekStart;
  readonly today: Day;
};

/** Where the calendar stands: the first day in the picture and the chosen day, which may be outside of a band. */
export type Stand = { readonly from: Day; readonly day: Day };

/** The band shows a whole month from the week of its 1st, not simply some weeks. */
export const showsMonth = (lens: Pick<Lens, "view" | "step" | "weeks">): boolean =>
  (lens.view === "weeks" || lens.view === "phone") && lens.weeks > 1 && (lens.step === "month" || lens.weeks >= 5);

/** Days in the picture. The list has no end of its own. */
export const daysInView = (lens: Lens, from: Day): number => {
  switch (lens.view) {
    case "hours":
      return lens.step === "day" ? 1 : 7;
    case "year":
      return firstOfMonth(monthOfDay(from) + 12) - from;
    case "list":
      return 56;
    default:
      return 7 * lens.weeks;
  }
};

/** The first day of the picture that shows a day. */
export const firstDayFor = (lens: Lens, day: Day): Day => {
  switch (lens.view) {
    case "hours":
      return lens.step === "day" ? day : startOfWeek(day, lens.weekStart);
    case "year":
      return firstOfMonth(partsOfDay(day)[0] * 12);
    case "list":
      return lens.today;
    default:
      return topWeekFor(day, lens.weeks, showsMonth(lens), lens.weekStart);
  }
};

/** A first day from outside, such as from an address, moved to where this picture can begin. */
export const properFirst = (lens: Lens, from: Day): Day =>
  lens.view === "weeks" || lens.view === "phone" ? startOfWeek(from, lens.weekStart) : firstDayFor(lens, from);

const shows = (lens: Lens, from: Day, day: Day) => day >= from && day < from + daysInView(lens, from);

/** The picture of a step where all of it has room. */
const roomyLens = (lens: Lens, step: TimeCalendarStep): Lens => ({
  ...lens,
  step,
  view: viewOf(step, { phone: false, times: true }),
  weeks: WEEKS_OF[step] ?? 6,
});

/**
 * Whether the chosen day lies outside of the picture, where the told step and first day alone would say something else:
 * fewer weeks of a month fitted, or a month stood in for three weeks.
 */
export const awayFrom = (lens: Lens, step: TimeCalendarStep, { from, day }: Stand): boolean | undefined => {
  const shown = shows(lens, from, day);
  return shown === shows(roomyLens(lens, step), from, day) ? undefined : !shown;
};

/** What a place says about the picture that it was told for. */
export type ToldPicture = { step: TimeCalendarStep; day: Day; from: Day | undefined; away?: boolean };

/**
 * The first day of the picture that a place opens with. `from` is the first day that was really on the screen, also when
 * there was no room for the chosen step and another one stood in for it. So the picture begins there, whatever step shows
 * now. One thing comes before it: a chosen day that was in the told picture is in this one as well. Where fewer weeks fit
 * it stands in the last of them, and a week or a day that stands in for weeks is its own.
 * Only a year cannot begin at `from`: weeks that show January often begin in December. It is the year of the day someone
 * looked at in the told picture, as when an open page gets narrow.
 */
export const openingFirst = (lens: Lens, { step, day, from, away }: ToldPicture): Day => {
  if (from === undefined) return firstDayFor(lens, day);
  const first = properFirst(lens, from);
  if (step === "year" || lens.view === "list") return first;
  const told = roomyLens(lens, step);
  if (lens.view === "year") return firstDayFor(lens, dayLookedAt(told, { from, day: away ? from - 1 : day }));
  const wasShown = away === undefined ? shows(told, properFirst(told, from), day) : !away;
  if (!wasShown || shows(lens, first, day)) return first;
  return lens.view === "hours" ? firstDayFor(lens, day) : startOfWeek(day, lens.weekStart) - 7 * (lens.weeks - 1);
};

/** The day someone looks at. It stays in the picture when the step changes: the chosen one, else today, else the middle. */
export const dayLookedAt = (lens: Lens, { from, day }: Stand): Day => {
  if (lens.view === "list") return lens.today;
  if (lens.view === "hours" || lens.view === "year") return shows(lens, from, day) ? day : from;
  if (showsMonth(lens)) {
    const month = focusMonth(from, lens.weeks);
    return monthOfDay(day) === month ? day : monthOfDay(lens.today) === month ? lens.today : firstOfMonth(month);
  }
  if (shows(lens, from, day)) return day;
  return shows(lens, from, lens.today) ? lens.today : from + 7 * Math.floor((lens.weeks - 1) / 2) + 3;
};

/**
 * One page on or back from where the calendar leads right now, not from what is still gliding past. So every click counts:
 * twelve quick ones are twelve pages.
 */
export const turned = (lens: Lens, { from, day }: Stand, by: number): Stand => {
  switch (lens.view) {
    case "list":
      return { from, day };
    case "hours": {
      const length = lens.step === "day" ? 1 : 7;
      return along(lens, { from, day }, from + length * by);
    }
    case "year":
      return along(lens, { from, day }, addMonths(from, 12 * by));
    default: {
      if (showsMonth(lens)) {
        const month = focusMonth(from, lens.weeks) + by;
        const first = firstOfMonth(month);
        return { from: firstDayFor(lens, first), day: monthOfDay(lens.today) === month ? lens.today : first };
      }
      const next = from + 7 * lens.weeks * by;
      return { from: next, day: shows(lens, from, day) ? day + 7 * lens.weeks * by : next + columnOf(day, lens.weekStart) };
    }
  }
};

/**
 * The picture went to another first day by itself, such as by swiping. In day, week and year the chosen day goes along, by
 * its weekday or its date. In the band it stays, because rolling past is not choosing.
 */
export const along = (lens: Lens, { day }: Stand, from: Day): Stand => {
  if (lens.view === "hours") return { from, day: lens.step === "day" ? from : from + columnOf(day, lens.weekStart) };
  if (lens.view === "year") {
    const [, month, date] = partsOfDay(day);
    const inYear = monthOfDay(from) + month;
    return { from, day: firstOfMonth(inYear) + Math.min(date, monthLength(inYear)) - 1 };
  }
  return { from, day };
};

/** The way to another first day in pages or rows. A near one is glided to, a far one stands at once. */
export const isNear = (lens: Lens, from: Day, to: Day): boolean => {
  const way = Math.abs(to - from);
  switch (lens.view) {
    case "hours":
      return way <= 2 * (lens.step === "day" ? 1 : 7);
    case "year":
      return way <= 3 * 366;
    default:
      return way <= 8 * 7;
  }
};
