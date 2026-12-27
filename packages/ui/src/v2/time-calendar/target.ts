import { clamp, DAY_MINUTES, type Day, dayOfMinute, type WallMinute } from "./days";
import { DEFAULT_MINUTES, type Entry, movedBy, STEP_MINUTES } from "./entries";
import type { Zone } from "./zone";

/** From when to when something is, on the wall clock. */
export type Times = Pick<Entry, "from" | "to" | "allDay">;

/** Where the pointer is: a day, and over the hours the minute of that day from 0 to 1440. */
export type Aim = { readonly day: Day; readonly minute?: number };

/**
 * What the pointer holds. `by` says what it counts in: whole days, or the minutes of the hours. `offset` is how far
 * behind the beginning an entry was taken, or behind the edge that is pulled, so that it does not jump below the pointer.
 */
export type Hold =
  | HeldEntry
  | { readonly kind: "new"; readonly by: "days"; readonly day: Day }
  | { readonly kind: "new"; readonly by: "minutes"; readonly from: WallMinute }
  /** Something from outside of the calendar, which has no time yet. */
  | { readonly kind: "incoming"; readonly minutes: number; readonly task: boolean };
type HeldEntry = {
  readonly kind: "move" | "start" | "end";
  readonly by: "days" | "minutes";
  readonly entry: Entry;
  /** How long it is on the clock wherever that has all of its hours (`Saving.lengthOf`). */
  readonly length: number;
  readonly offset: number;
};

const nearestStep = (minute: number) => Math.round(minute / STEP_MINUTES) * STEP_MINUTES;
/** So close to a time that it means this one, also where it lies beside the quarters of an hour. */
const isAt = (minute: number, own: WallMinute) => Math.abs(minute - own) < STEP_MINUTES / 2;
const stepBefore = (minute: number) => Math.floor(minute / STEP_MINUTES) * STEP_MINUTES;
/** The day in which something ends. Midnight belongs to the day before. */
const lastDayOf = ({ from, to }: Pick<Entry, "from" | "to">): Day => Math.max(dayOfMinute(from), dayOfMinute(to - 1));

/** How far from the beginning of an entry the pointer took it, and in the hours how far from the edge that it pulls. */
export const offsetIn = (entry: Entry, kind: HeldEntry["kind"], by: "days" | "minutes", { day, minute = 0 }: Aim): number => {
  if (kind === "move") return by === "days" ? clamp(day, entry.first, entry.last) - entry.first : day * DAY_MINUTES + minute - entry.from;
  if (by === "days") return 0;
  return minute - (kind === "start" ? entry.from - entry.first * DAY_MINUTES : entry.to - lastDayOf(entry) * DAY_MINUTES);
};

const onDays = (hold: HeldEntry, day: Day, zone: Zone): Times => {
  const { entry } = hold;
  const { from, to, allDay } = entry;
  if (hold.kind === "move") return movedBy(entry, (day - hold.offset - entry.first) * DAY_MINUTES, hold.length, zone);
  const last = lastDayOf(entry);
  if (hold.kind === "start") {
    const next = from + (Math.min(day, last) - entry.first) * DAY_MINUTES;
    return { from: allDay ? Math.min(next, to - DAY_MINUTES) : Math.min(zone.existing(next), before(to, STEP_MINUTES, zone)), to, allDay };
  }
  const next = to + (Math.max(day, entry.first) - last) * DAY_MINUTES;
  return { from, to: allDay ? Math.max(next, from + DAY_MINUTES) : Math.max(zone.existing(next), after(from, STEP_MINUTES, zone)), allDay };
};

/** Drawn over the hours. It stays in the day it began in, on either side of where it began. */
const drawn = (start: WallMinute, minute: number, zone: Zone): Times => {
  const begin = dayOfMinute(start) * DAY_MINUTES;
  const at = begin + minute;
  const from = zone.existing(at >= start ? start : stepBefore(at));
  const to = at >= start ? Math.min(nearestStep(at), begin + DAY_MINUTES) : start + STEP_MINUTES;
  return { from, to: Math.max(zone.existing(to), after(from, STEP_MINUTES, zone)), allDay: false };
};

/** In quarters of an hour. The time that an entry has now stays reachable, so that one put back never changes. */
const onMinutes = (hold: HeldEntry, day: Day, minute: number, zone: Zone): Times => {
  const midnight = day * DAY_MINUTES;
  const { entry } = hold;
  const { from, to } = entry;
  if (hold.kind === "move") {
    const { length } = hold;
    const at = midnight + minute - hold.offset;
    const inOneDay = lastDayOf(entry) === entry.first;
    // On another day it is the same time of the clock.
    const own = from + Math.round((at - from) / DAY_MINUTES) * DAY_MINUTES;
    if (isAt(at, own) && (!inOneDay || dayOfMinute(own) === day)) return movedBy(entry, own - from, length, zone);
    let next = nearestStep(at);
    // What fits into a day does not slip over midnight.
    if (inOneDay) next = clamp(next, midnight, midnight + DAY_MINUTES - Math.max(length, STEP_MINUTES));
    return movedBy(entry, next - from, length, zone);
  }
  if (hold.kind === "start") {
    const begin = entry.first * DAY_MINUTES;
    const at = begin + minute - hold.offset;
    if (isAt(at, from)) return { from, to, allDay: false };
    return {
      from: Math.min(zone.existing(clamp(nearestStep(at), begin, to - STEP_MINUTES)), before(to, STEP_MINUTES, zone)),
      to,
      allDay: false,
    };
  }
  const begin = lastDayOf(entry) * DAY_MINUTES;
  const at = begin + minute - hold.offset;
  if (isAt(at, to)) return { from, to, allDay: false };
  const next = zone.existing(clamp(nearestStep(at), from + STEP_MINUTES, begin + DAY_MINUTES));
  return { from, to: Math.max(next, after(from, STEP_MINUTES, zone)), allDay: false };
};

/** Where what is held would land. */
export const targetOf = (hold: Hold, { day, minute }: Aim, zone: Zone): Times => {
  if (hold.kind === "incoming") {
    if (minute === undefined) return wholeDay(day);
    const length = hold.task ? 0 : Math.max(STEP_MINUTES, hold.minutes);
    const last = lastStart(day, Math.max(STEP_MINUTES, Math.min(length, DAY_MINUTES)), zone);
    const from = zone.existing(Math.max(day * DAY_MINUTES, Math.min(nearestStep(day * DAY_MINUTES + minute), last)));
    return { from, to: after(from, length, zone), allDay: false };
  }
  if (hold.kind === "new") {
    if (hold.by === "minutes") return drawn(hold.from, minute ?? hold.from - dayOfMinute(hold.from) * DAY_MINUTES, zone);
    return { from: Math.min(hold.day, day) * DAY_MINUTES, to: (Math.max(hold.day, day) + 1) * DAY_MINUTES, allDay: true };
  }
  if (hold.by === "days") return onDays(hold, day, zone);
  if (minute !== undefined) return onMinutes(hold, day, minute, zone);
  // The hours made room for a picture without them meanwhile, so only the day still says something.
  const { entry, length } = hold;
  const { from, to } = entry;
  return hold.kind === "move" ? movedBy(entry, (day - entry.first) * DAY_MINUTES, length, zone) : { from, to, allDay: false };
};

export const sameTimes = (a: Times, b: Times): boolean => a.from === b.from && a.to === b.to && a.allDay === b.allDay;

export const wholeDay = (day: Day): Times => ({ from: day * DAY_MINUTES, to: (day + 1) * DAY_MINUTES, allDay: true });

/** What the clock shows so many real minutes later. Where it goes back, that is what it would show without the change. */
const after = (from: WallMinute, minutes: number, zone: Zone): WallMinute =>
  Math.max(from + minutes, zone.wallOf(zone.instantOf(from) + minutes * 60_000));
/** The same so many real minutes earlier. */
const before = (to: WallMinute, minutes: number, zone: Zone): WallMinute =>
  Math.min(to - minutes, zone.wallOf(zone.instantOf(to) - minutes * 60_000));
/** The last time of a day from which on it still has so many real minutes. */
const lastStart = (day: Day, minutes: number, zone: Zone): WallMinute => before((day + 1) * DAY_MINUTES, minutes, zone);

/** One real hour from a time on, which begins earlier where the day has none left. */
export const oneHour = (from: WallMinute, zone: Zone): Times => {
  const begin = zone.existing(Math.min(from, lastStart(dayOfMinute(from), DEFAULT_MINUTES, zone)));
  return { from: begin, to: after(begin, DEFAULT_MINUTES, zone), allDay: false };
};

/** The half hour in which a time lies. */
export const halfHour = (minute: number): number => Math.floor(minute / 30) * 30;

/**
 * What Alt and an arrow do to an entry: a day or a week, and in the hours a quarter of an hour. `end` moves only its end,
 * and answers with nothing where it would get too short. `length` as in `Hold`.
 */
export const nudged = (
  entry: Entry,
  key: string,
  { hours, end, length }: { hours: boolean; end: boolean; length: number },
  zone: Zone,
): Times | undefined => {
  const sideways = key === "ArrowLeft" || key === "ArrowRight";
  const forward = key === "ArrowRight" || key === "ArrowDown" ? 1 : -1;
  const by = forward * (sideways ? DAY_MINUTES : hours && !entry.bar ? STEP_MINUTES : 7 * DAY_MINUTES);
  // Back from the end of a missing hour it goes on before it, because the quarter in it would lead to the same time again.
  const stepped = (minute: WallMinute) => {
    const next = zone.existing(minute + by);
    return by < 0 && next >= minute ? before(minute, -by, zone) : next;
  };
  if (!end) return movedBy(entry, entry.allDay ? by : stepped(entry.from) - entry.from, length, zone);
  const { from, allDay } = entry;
  const to = allDay ? entry.to + by : stepped(entry.to);
  return to - from < (allDay ? DAY_MINUTES : STEP_MINUTES) ? undefined : { from, to, allDay };
};
