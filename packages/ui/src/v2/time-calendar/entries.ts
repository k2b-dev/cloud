import { clamp, DAY_MINUTES, type Day, dayOfMinute, startOfWeek, type WallMinute, type WeekStart } from "./days";
import type { TimeCalendarEvent, TimeCalendarTimes } from "./types";
import { readTime, type Zone } from "./zone";

/** Room for an event without an end, and the least length of one with an end. */
export const DEFAULT_MINUTES = 60;
export const STEP_MINUTES = 15;

/** An event of the application, read once into days and minutes. Everything the calendar draws or moves is one of these. */
export type Entry = {
  readonly id: string;
  readonly event: TimeCalendarEvent;
  readonly title: string;
  readonly allDay: boolean;
  /** Due at `from`, without a length of its own. */
  readonly task: boolean;
  readonly from: WallMinute;
  /** Exclusive, and always after `from` except for a task with a time: this is the room it takes. */
  readonly to: WallMinute;
  /** What the clock shows at the end, or nothing without one. In a double hour this can be before `from`. */
  readonly clockEnd: WallMinute | undefined;
  /** The instants the application gave, so that an untouched end comes back exactly, also in a double hour. */
  readonly start?: number;
  readonly end?: number;
  /** Whole days or at least 24 hours: a bar over its days. Everything else stands at its first day with its time. */
  readonly bar: boolean;
  readonly first: Day;
  /** The last day it covers as a bar, else `first`. */
  readonly last: Day;
  /** The last day it touches, also when it only runs past midnight. */
  readonly until: Day;
};

/** Which day an exclusive end closes: midnight closes the day before, also when that zone's day begins at 01:00. */
const closingDay = (to: WallMinute, zone: Zone): Day => {
  const day = dayOfMinute(to);
  return to <= zone.existing(day * DAY_MINUTES) ? day - 1 : day;
};

type Span = { from: WallMinute; to: WallMinute; allDay: boolean; task: boolean };

/** Which days a span covers. Also for a preview while something is dragged or drawn. */
export const spanDays = ({ from, to, allDay, task }: Span, zone: Zone): Pick<Entry, "bar" | "first" | "last" | "until"> => {
  const first = dayOfMinute(from);
  const until = task && !allDay ? first : Math.max(first, closingDay(to, zone));
  const bar = allDay || to - from >= DAY_MINUTES;
  return { bar, first, last: bar ? until : first, until };
};

/** Reads one event, or nothing when its start is no time. */
export const readEntry = (event: TimeCalendarEvent, zone: Zone): Entry | undefined => {
  const start = readTime(event.start, zone);
  if (!start) return undefined;
  const end = event.end === undefined ? undefined : readTime(event.end, zone);
  const task = event.kind === "task";
  const allDay = event.allDay ?? start.dayOnly;
  const base = { id: event.id, event, title: event.title.trim(), allDay, task };
  if (allDay) {
    const first = dayOfMinute(start.minute);
    const last = end && !task ? Math.max(first, closingDay(end.minute, zone)) : first;
    const span = { from: first * DAY_MINUTES, to: (last + 1) * DAY_MINUTES, allDay, task };
    return { ...base, ...span, clockEnd: undefined, ...spanDays(span, zone) };
  }
  const from = start.minute;
  let to = from;
  if (!task) {
    // Without an end it stays on its day, however late it begins.
    if (!end) to = Math.min(from + DEFAULT_MINUTES, (dayOfMinute(from) + 1) * DAY_MINUTES);
    else if (end.minute > from) to = end.minute;
    else {
      // The clock went back in between, or the end is wrong. The first has a real length to show.
      const real = start.instant !== undefined && end.instant !== undefined ? Math.round((end.instant - start.instant) / 60_000) : 0;
      to = from + Math.max(STEP_MINUTES, real);
    }
  }
  const span = { from, to, allDay, task };
  return {
    ...base,
    ...span,
    clockEnd: task ? undefined : end?.minute,
    ...(start.instant !== undefined && { start: start.instant }),
    ...(end?.instant !== undefined && !task && { end: end.instant }),
    ...spanDays(span, zone),
  };
};

/** The times of a span for the application, whole days with the midnight after them as the end. */
export const timesOf = (span: Pick<Entry, "from" | "to" | "allDay">, zone: Zone): TimeCalendarTimes => ({
  start: new Date(zone.instantOf(span.from)),
  end: new Date(zone.instantOf(span.to)),
  allDay: span.allDay,
});

/** As `timesOf`, but an edge of the entry that did not move keeps its exact instant, also in a double hour. */
export const changedTimes = (entry: Entry, next: Pick<Entry, "from" | "to" | "allDay">, zone: Zone): TimeCalendarTimes => {
  const times = timesOf(next, zone);
  if (next.allDay || entry.allDay) return times;
  return {
    ...times,
    start: next.from === entry.from && entry.start !== undefined ? new Date(entry.start) : times.start,
    end: next.to === entry.to && entry.end !== undefined ? new Date(entry.end) : times.end,
  };
};

/** Moves an entry on the clock. `length` stays what the clock shows, and a start or an end in a missing hour goes behind it. */
export const movedBy = (entry: Entry, minutes: number, length: number, zone: Zone): Pick<Entry, "from" | "to" | "allDay"> => {
  const { from, to, allDay } = entry;
  if (minutes === 0) return { from, to, allDay };
  if (allDay) return { from: from + minutes, to: from + minutes + length, allDay };
  const next = zone.existing(from + minutes);
  return { from: next, to: zone.existing(next + length), allDay };
};

/** The order of every list and lane: bars by their day and length, then the timed ones by the clock, then by title. */
export const entryOrder = (locale: string): ((a: Entry, b: Entry) => number) => {
  const { compare } = new Intl.Collator(locale, { numeric: true });
  return (a, b) =>
    Number(b.bar) - Number(a.bar) ||
    (a.bar ? a.first - b.first || b.last - a.last : a.from - b.from || a.to - b.to) ||
    compare(a.title, b.title) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
};

/** Entries that reach over more weeks than this are looked at for every week instead of being listed in each. */
const LONG_WEEKS = 60;

/** All entries, found by day without going through all of them. */
export type EntryIndex = {
  readonly all: readonly Entry[];
  readonly zone: Zone;
  readonly weekStart: WeekStart;
  get: (id: string) => Entry | undefined;
  /**
   * Entries that touch the week of a day, in order. The array is the same one as in the index before when nothing in
   * that week changed, so a memo per week compares it by identity.
   */
  week: (day: Day) => readonly Entry[];
  /** Entries that touch any day of a span, both ends included, in order. */
  between: (first: Day, last: Day) => readonly Entry[];
  /** Entries of one day as a list shows them, with those that began the night before. */
  day: (day: Day) => readonly Entry[];
  /** The weeks someone read so far, by their first day. */
  readonly read: ReadonlyMap<Day, readonly Entry[]>;
};

const NONE: readonly Entry[] = [];

/** Whether two things of an application hold the same, down to their last field. */
const sameValue = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  const [left, right] = [a, b] as Record<string, unknown>[];
  const keys = Object.keys(left!);
  return keys.length === Object.keys(right!).length && keys.every((key) => key in right! && sameValue(left![key], right![key]));
};

/**
 * Reads and sorts the events into their weeks. `before` is the last index: an event with the same contents keeps its
 * entry and a week with the same entries its array, so data that arrives again draws nothing again.
 */
export const createIndex = (
  events: readonly TimeCalendarEvent[],
  options: { zone: Zone; weekStart: WeekStart; locale: string },
  before?: EntryIndex,
): EntryIndex => {
  const { zone, weekStart, locale } = options;
  // Only what was read, never the index itself: each one would hold on to the one before it.
  const drawn = before?.weekStart === weekStart ? before.read : undefined;
  // Another zone gives the same event other days.
  const known = before?.zone === zone ? before : undefined;
  const order = entryOrder(locale);
  const byId = new Map<string, Entry>();
  for (const event of events) {
    const old = known?.get(event.id);
    const entry = old && sameValue(old.event, event) ? old : readEntry(event, zone);
    if (entry) byId.set(event.id, entry);
  }
  const all = [...byId.values()].sort(order);
  const weeks = new Map<Day, Entry[]>();
  const long: Entry[] = [];
  for (const entry of all) {
    const last = startOfWeek(entry.until, weekStart);
    const first = startOfWeek(entry.first, weekStart);
    if ((last - first) / 7 > LONG_WEEKS) {
      long.push(entry);
      continue;
    }
    for (let week = first; week <= last; week += 7) {
      const list = weeks.get(week);
      if (list) list.push(entry);
      else weeks.set(week, [entry]);
    }
  }
  const built = new Map<Day, readonly Entry[]>();
  const week = (day: Day): readonly Entry[] => {
    const start = startOfWeek(day, weekStart);
    const known = built.get(start);
    if (known) return known;
    const listed = weeks.get(start) ?? NONE;
    const reaching = long.filter((entry) => entry.first < start + 7 && entry.until >= start);
    let list = reaching.length > 0 ? [...reaching, ...listed].sort(order) : listed;
    const old = drawn?.get(start);
    if (old && old.length === list.length && old.every((entry, index) => entry === list[index])) list = old;
    built.set(start, list);
    return list;
  };
  const between = (first: Day, last: Day): readonly Entry[] => {
    if (startOfWeek(first, weekStart) === startOfWeek(last, weekStart)) {
      return week(first).filter((entry) => entry.first <= last && entry.until >= first);
    }
    const found = new Set<Entry>();
    for (let start = startOfWeek(first, weekStart); start <= last; start += 7) {
      for (const entry of week(start)) if (entry.first <= last && entry.until >= first) found.add(entry);
    }
    return [...found].sort(order);
  };
  return { all, zone, weekStart, get: (id) => byId.get(id), week, between, day: (day) => between(day, day), read: built };
};

/** The part of an entry that lies on one day, in minutes of that day. */
export const partOnDay = (entry: Pick<Entry, "from" | "to">, day: Day): { from: number; to: number } => ({
  from: clamp(entry.from - day * DAY_MINUTES, 0, DAY_MINUTES),
  to: clamp(entry.to - day * DAY_MINUTES, 0, DAY_MINUTES),
});
