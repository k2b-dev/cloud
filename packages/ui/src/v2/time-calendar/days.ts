/**
 * Days as whole numbers since 1970-01-01 and times as minutes of the wall clock since that midnight. Everything the
 * calendar works out runs on these two, so no `Date` and no `Intl` is made while something moves, and an entry keeps
 * its length across a change of the clocks. `zone.ts` is the only border to instants.
 */

/** Whole days since 1970-01-01. */
export type Day = number;
/** Minutes of the wall clock since the midnight of 1970-01-01. */
export type WallMinute = number;
/** A month as `year * 12 + month`, with January as 0. */
export type Month = number;
export type WeekStart = 0 | 1;

export const DAY_MINUTES = 1440;

/** The day of a `YYYY-MM-DD`, also at the head of a longer text; NaN for anything else and for a day that does not exist. */
export const dayOfKey = (key: string): Day => {
  const match = /^(\d{4})-(\d\d)-(\d\d)(?!\d)/.exec(key);
  if (!match) return Number.NaN;
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (month < 1 || month > 12 || date < 1) return Number.NaN;
  const first = firstOfMonth(year * 12 + month - 1);
  return date <= monthLength(year * 12 + month - 1) ? first + date - 1 : Number.NaN;
};

export const keyOfDay = (day: Day): string => {
  const [year, month, date] = partsOfDay(day);
  return `${String(year).padStart(4, "0")}-${String(month + 1).padStart(2, "0")}-${String(date).padStart(2, "0")}`;
};

/** Year, month from 0 and date of a day. Counted in eras of 400 years that begin in March, where a leap day comes last. */
export const partsOfDay = (day: Day): [year: number, month: number, date: number] => {
  const shifted = day + 719_468;
  const era = Math.floor(shifted / 146_097);
  const ofEra = shifted - era * 146_097;
  const yearOfEra = Math.floor((ofEra - Math.floor(ofEra / 1460) + Math.floor(ofEra / 36_524) - Math.floor(ofEra / 146_096)) / 365);
  const ofYear = ofEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const fromMarch = Math.floor((5 * ofYear + 2) / 153);
  const month = fromMarch < 10 ? fromMarch + 2 : fromMarch - 10;
  return [yearOfEra + era * 400 + (month < 2 ? 1 : 0), month, ofYear - Math.floor((153 * fromMarch + 2) / 5) + 1];
};

export const monthOfDay = (day: Day): Month => {
  const [year, month] = partsOfDay(day);
  return year * 12 + month;
};

export const firstOfMonth = (month: Month): Day => {
  const index = month - Math.floor(month / 12) * 12;
  const year = Math.floor(month / 12) - (index < 2 ? 1 : 0);
  const era = Math.floor(year / 400);
  const yearOfEra = year - era * 400;
  const ofYear = Math.floor((153 * (index < 2 ? index + 10 : index - 2) + 2) / 5);
  return era * 146_097 + yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + ofYear - 719_468;
};

export const monthLength = (month: Month): number => firstOfMonth(month + 1) - firstOfMonth(month);

/** The same date some months on. A 31st becomes the last day of a shorter month. */
export const addMonths = (day: Day, months: number): Day => {
  const [, , date] = partsOfDay(day);
  const month = monthOfDay(day) + months;
  return firstOfMonth(month) + Math.min(date, monthLength(month)) - 1;
};

/** 0 is Sunday. */
export const weekdayOf = (day: Day): number => (((day + 4) % 7) + 7) % 7;

/** The place of a day in its week, from 0. */
export const columnOf = (day: Day, weekStart: WeekStart): number => (weekdayOf(day) - weekStart + 7) % 7;

export const startOfWeek = (day: Day, weekStart: WeekStart): Day => day - columnOf(day, weekStart);

/** The ISO week of a row: the one of its Thursday, also when the row begins on a Sunday. */
export const weekNumberOf = (day: Day, weekStart: WeekStart): number => {
  const thursday = startOfWeek(day, weekStart) + ((4 - weekStart + 7) % 7);
  return 1 + Math.floor((thursday - firstOfMonth(partsOfDay(thursday)[0] * 12)) / 7);
};

export const dayOfMinute = (minute: WallMinute): Day => Math.floor(minute / DAY_MINUTES);

export const clamp = (value: number, least: number, most: number): number => Math.max(least, Math.min(most, value));
