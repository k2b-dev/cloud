import { DAY_MINUTES, type Day, dayOfMinute, type WallMinute } from "./days";
import { DEFAULT_MINUTES, type Entry, STEP_MINUTES } from "./entries";
import type { Zone } from "./zone";

/** From when to when something is, on the wall clock. */
export type Times = Pick<Entry, "from" | "to" | "allDay">;

export const wholeDay = (day: Day): Times => ({ from: day * DAY_MINUTES, to: (day + 1) * DAY_MINUTES, allDay: true });

/** What the clock shows so many real minutes later. Where it goes back, that is what it would show without the change. */
const after = (from: WallMinute, minutes: number, zone: Zone): WallMinute =>
  Math.max(from + minutes, zone.wallOf(zone.instantOf(from) + minutes * 60_000));

/** One real hour from a time on, which begins earlier where the day has none left. */
export const oneHour = (from: WallMinute, zone: Zone): Times => {
  const midnight = zone.instantOf((dayOfMinute(from) + 1) * DAY_MINUTES);
  const begin = zone.existing(Math.min(from, zone.wallOf(midnight - DEFAULT_MINUTES * 60_000)));
  return { from: begin, to: after(begin, DEFAULT_MINUTES, zone), allDay: false };
};

/** The quarter of an hour in which a time lies, the least that a finger can mark. */
export const quarter = (at: WallMinute, zone: Zone): Times => {
  const from = zone.existing(Math.floor(at / STEP_MINUTES) * STEP_MINUTES);
  return { from, to: after(from, STEP_MINUTES, zone), allDay: false };
};

/** The half hour in which a time lies. */
export const halfHour = (minute: number): number => Math.floor(minute / 30) * 30;
