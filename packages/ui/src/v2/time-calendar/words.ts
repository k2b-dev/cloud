import { DAY_MINUTES, type Day, dayOfMinute, type Month, partsOfDay, weekdayOf } from "./days";
import type { Entry } from "./entries";
import { type TimeCalendarMessages, timeCalendarMessages } from "./messages";

type DateOptions = { year?: boolean; weekday?: "short" | "long" | false; month?: "short" | "long" };

/** Dates and times in the reader's language. The `Intl` work is done once per language, so none of these makes a formatter. */
export type Words = {
  readonly locale: string;
  readonly messages: TimeCalendarMessages;
  /** Names by month from 0 and by weekday from Sunday. */
  readonly months: readonly string[];
  readonly shortMonths: readonly string[];
  readonly weekdays: readonly string[];
  readonly shortWeekdays: readonly string[];
  /** "Wed, March 17, 2027"; the year and the short weekday are on unless told otherwise. */
  date: (day: Day, options?: DateOptions) => string;
  /** "March 15–21, 2027", as short as both ends allow. */
  span: (first: Day, last: Day, options?: Omit<DateOptions, "weekday">) => string;
  /** "Mar 17" */
  shortDate: (day: Day) => string;
  month: (month: Month, form?: "short" | "long") => string;
  /** "09:30", or "9:30 AM" and "9 AM" where the language counts twelve hours. Midnight at the end of a day reads 00:00. */
  time: (minute: number) => string;
  /** For a narrow place: like `time`, but without AM and PM unless it is a full hour. */
  narrowTime: (minute: number) => string;
  times: (from: number, to: number) => string;
  /** When an entry is, in one line. `year: false` leaves the year out where the picture already says it. */
  when: (span: Pick<Entry, "from" | "to" | "allDay" | "task" | "first" | "until" | "clockEnd">, options?: { year?: boolean }) => string;
  /** The name of an entry for a screen reader: title, time and place. */
  name: (entry: Entry) => string;
};

const NO_YEAR = { year: false } as const;

const readWords = (locale: string): Words => {
  const messages = timeCalendarMessages(locale);
  const names = (options: Intl.DateTimeFormatOptions, dates: readonly number[]) => {
    const format = new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" });
    return dates.map((date) => format.format(date));
  };
  const months = names(
    { month: "long" },
    Array.from({ length: 12 }, (_, month) => Date.UTC(2023, month, 1)),
  );
  // 1 January 2023 is a Sunday
  const week = Array.from({ length: 7 }, (_, day) => Date.UTC(2023, 0, 1 + day));
  const weekdays = names({ weekday: "long" }, week);
  const shortWeekdays = names({ weekday: "short" }, week).map((name) => name.replace(/\.$/, ""));
  // Not from `Intl`, whose short names differ from one browser to the next and from the server ("Sep", "Sept.").
  const shortMonths = months.map((name) => (name.length <= 4 ? name : name.slice(0, 3)));
  const order = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", timeZone: "UTC" })
    .formatToParts(0)
    .flatMap(({ type }) => (type === "day" || type === "month" ? [type] : []));
  const monthFirst = order[0] === "month";
  const dot = locale.toLowerCase().startsWith("de") ? "." : "";
  const twelve = new Intl.DateTimeFormat(locale, { hour: "numeric", timeZone: "UTC" }).resolvedOptions().hour12 === true;

  const nameOf = (month: number, form: "short" | "long" = "long") => (form === "short" ? shortMonths : months)[month]!;
  const dayAndMonth = (date: string, month: string) => (monthFirst ? `${month} ${date}` : `${date} ${month}`);
  const withYear = (text: string, year: number) => (monthFirst ? `${text}, ${year}` : `${text} ${year}`);

  const date: Words["date"] = (day, { year = true, weekday = "short", month } = {}) => {
    const [inYear, inMonth, inDate] = partsOfDay(day);
    const text = dayAndMonth(`${inDate}${dot}`, nameOf(inMonth, month));
    const dated = year ? withYear(text, inYear) : text;
    return weekday ? `${(weekday === "long" ? weekdays : shortWeekdays)[weekdayOf(day)]}, ${dated}` : dated;
  };
  const span: Words["span"] = (first, last, { year = true, month } = {}) => {
    if (first === last) return date(first, { year, month });
    const [a, b] = [partsOfDay(first), partsOfDay(last)];
    const plain = (day: Day, dated: boolean) => date(day, { year: dated, weekday: false, month });
    if (a[0] !== b[0]) return `${plain(first, true)} – ${plain(last, true)}`;
    if (a[1] !== b[1]) return `${plain(first, false)} – ${plain(last, year)}`;
    const text = dayAndMonth(`${a[2]}${dot}–${b[2]}${dot}`, nameOf(a[1], month));
    return year ? withYear(text, a[0]) : text;
  };
  const clock = (minute: number): [hour: number, minute: number] => {
    const ofDay = ((minute % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
    return [Math.floor(ofDay / 60), ofDay % 60];
  };
  const two = (value: number) => String(value).padStart(2, "0");
  const digits = (minute: number) => {
    const [hour, rest] = clock(minute);
    if (!twelve) return `${two(hour)}:${two(rest)}`;
    return `${hour % 12 || 12}${rest ? `:${two(rest)}` : ""}`;
  };
  const half = (minute: number) => (clock(minute)[0] < 12 ? "AM" : "PM");
  const time = (minute: number) => (twelve ? `${digits(minute)} ${half(minute)}` : digits(minute));
  const narrowTime = (minute: number) => (twelve && clock(minute)[1] > 0 ? digits(minute) : time(minute));
  const times = (from: number, to: number) =>
    !twelve
      ? `${digits(from)}–${digits(to)}`
      : half(from) === half(to) && to > from
        ? `${digits(from)}–${time(to)}`
        : `${time(from)} – ${time(to)}`;
  const when: Words["when"] = (entry, { year = true } = {}) => {
    const { first, until, from, to, allDay, task, clockEnd } = entry;
    if (task) return messages.due({ when: allDay ? date(first, { year }) : `${date(first, { year })}, ${time(from)}` });
    if (allDay) return span(first, until, { year }) + (until > first ? ` · ${messages.days({ count: until - first + 1 })}` : "");
    if (clockEnd === undefined) return `${date(first, { year })}, ${time(from)}`;
    if (first === until) return `${date(first, { year })}, ${times(from, clockEnd)}`;
    return `${date(first, NO_YEAR)}, ${time(from)} – ${date(dayOfMinute(to), NO_YEAR)}, ${time(to)}`;
  };
  return {
    locale,
    messages,
    months,
    shortMonths,
    weekdays,
    shortWeekdays,
    date,
    span,
    shortDate: (day) => date(day, { year: false, weekday: false, month: "short" }),
    month: (month, form) => {
      const index = ((month % 12) + 12) % 12;
      return `${nameOf(index, form)} ${(month - index) / 12}`;
    },
    time,
    narrowTime,
    times,
    when,
    name: (entry) =>
      [entry.title || messages.untitled, when(entry), entry.event.busy ? undefined : entry.event.lines?.[0]].filter(Boolean).join(", "),
  };
};

const known = new Map<string, Words>();

export const wordsFor = (locale: string): Words => {
  let words = known.get(locale);
  if (!words) {
    words = readWords(locale);
    known.set(locale, words);
  }
  return words;
};

/**
 * When an entry is, for a row below its day: the days of a bar that has several, both times, or only the end for one that
 * began the day before.
 */
export const dayWhen = (words: Words, entry: Entry, day: Day): string | undefined => {
  const { first, last, from, clockEnd, allDay, task } = entry;
  if (entry.bar) return last > first ? words.span(first, last, { year: false }) : undefined;
  if (allDay) return undefined;
  if (first < day && clockEnd !== undefined) return words.messages.until({ day: words.time(clockEnd) });
  return task || clockEnd === undefined ? words.time(from) : words.times(from, clockEnd);
};
