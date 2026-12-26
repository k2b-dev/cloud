import { DAY_MINUTES, type Day, dayOfMinute, type WallMinute } from "./days";
import { DEFAULT_MINUTES, type Entry } from "./entries";
import type { Zone } from "./zone";

/** From when to when something is, on the wall clock. */
export type Times = Pick<Entry, "from" | "to" | "allDay">;

export const wholeDay = (day: Day): Times => ({ from: day * DAY_MINUTES, to: (day + 1) * DAY_MINUTES, allDay: true });

/** One hour from a time on, which begins earlier where the day has none left. */
export const oneHour = (from: WallMinute, zone: Zone): Times => {
  const begin = zone.existing(Math.min(from, (dayOfMinute(from) + 1) * DAY_MINUTES - DEFAULT_MINUTES));
  return { from: begin, to: begin + DEFAULT_MINUTES, allDay: false };
};

/** The half hour in which a time lies. */
export const halfHour = (minute: number): number => Math.floor(minute / 30) * 30;
