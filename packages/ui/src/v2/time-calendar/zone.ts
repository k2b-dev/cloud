import { dates } from "@k2b/stdlib";
import { DAY_MINUTES, type Day, dayOfKey, keyOfDay, type WallMinute } from "./days";

/** Minutes of a day that the wall clock leaves out or shows twice, `to` exclusive. */
export type ClockChange = { kind: "missing" | "double"; from: WallMinute; to: WallMinute };

/** The border between instants and the wall clock of one IANA zone. */
export type Zone = {
  readonly name: string;
  /** What the wall clock shows at an instant in ms. */
  wallOf: (instant: number) => WallMinute;
  /** The instant of a wall time in ms: the first of a double one, and just after the gap for a missing one. */
  instantOf: (minute: WallMinute) => number;
  /** The change of the clocks on a day, if it has one. A gap at the very end of a day belongs to that day. */
  changeOn: (day: Day) => ClockChange | undefined;
  /** The same wall time, or the end of the gap for one that does not exist. */
  existing: (minute: WallMinute) => WallMinute;
};

const DAY_MS = 86_400_000;
const two = (value: number) => String(value).padStart(2, "0");

export const createZone = (timeZone: string): Zone => {
  const name = dates.normalizeTimeZone(timeZone);
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: name,
    calendar: "gregory",
    numberingSystem: "latn",
    hourCycle: "h23",
    era: "short",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  });
  /** Minutes the wall clock is ahead of UTC. */
  const readOffset = (instant: number): number => {
    const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
    for (const { type, value } of format.formatToParts(instant)) parts[type] = value;
    const year = parts.era === "BC" ? 1 - Number(parts.year) : Number(parts.year);
    const day = dayOfKey(`${String(year).padStart(4, "0")}-${two(Number(parts.month))}-${two(Number(parts.day))}`);
    return day * DAY_MINUTES + Number(parts.hour) * 60 + Number(parts.minute) - Math.floor(instant / 60_000);
  };
  // `Intl` is slow, and thousands of entries share a few hundred days. A zone changes its offset at most once within a
  // UTC day, so two offsets that are the same at both ends hold for the whole day.
  const atMidnight = new Map<number, number>();
  const midnightOffset = (utcDay: number): number => {
    let offset = atMidnight.get(utcDay);
    if (offset === undefined) {
      offset = readOffset(utcDay * DAY_MS);
      atMidnight.set(utcDay, offset);
    }
    return offset;
  };
  const offsetAt = (instant: number): number => {
    const utcDay = Math.floor(instant / DAY_MS);
    const offset = midnightOffset(utcDay);
    return offset === midnightOffset(utcDay + 1) ? offset : readOffset(instant);
  };
  const wallOf = (instant: number): WallMinute => Math.floor(instant / 60_000) + offsetAt(instant);
  const instantOf = (minute: WallMinute): number => {
    const utc = minute * 60_000;
    // the offsets on both sides of any change nearby; the earlier instant comes from the larger offset
    const [before, after] = [offsetAt(utc - DAY_MS), offsetAt(utc + DAY_MS)];
    const first = utc - Math.max(before, after) * 60_000;
    if (wallOf(first) === minute) return first;
    const second = utc - Math.min(before, after) * 60_000;
    if (wallOf(second) === minute) return second;
    // Missing: the clock jumped over it. The jump itself is where the wall time first passes it.
    let [low, high] = [first, second];
    while (high - low > 60_000) {
      const middle = Math.floor((low + high) / 120_000) * 60_000;
      if (wallOf(middle) < minute) low = middle;
      else high = middle;
    }
    return high;
  };
  const changes = new Map<Day, ClockChange | undefined>();
  const findChange = (day: Day): ClockChange | undefined => {
    const midnight = (day + 1) * DAY_MINUTES;
    const [begin, end] = [instantOf(day * DAY_MINUTES), instantOf(midnight)];
    const offset = offsetAt(begin);
    // The gap may be the midnight itself, so the day's first instant is already behind it.
    if (wallOf(begin) > day * DAY_MINUTES) return { kind: "missing", from: day * DAY_MINUTES, to: wallOf(begin) };
    const last = end - 60_000;
    if (last <= begin) return undefined;
    if (offsetAt(last) === offset) {
      // The day may also end early, with the gap right before midnight.
      const until = wallOf(last) + 1;
      return until < midnight ? { kind: "missing", from: until, to: midnight } : undefined;
    }
    let [low, high] = [begin, last];
    while (high - low > 60_000) {
      const middle = Math.floor((low + high) / 120_000) * 60_000;
      if (offsetAt(middle) === offset) low = middle;
      else high = middle;
    }
    const [until, next] = [wallOf(low) + 1, wallOf(high)];
    return next > until ? { kind: "missing", from: until, to: next } : { kind: "double", from: next, to: until };
  };
  const changeOn = (day: Day) => {
    if (!changes.has(day)) changes.set(day, findChange(day));
    return changes.get(day);
  };
  const existing = (minute: WallMinute): WallMinute => wallOf(instantOf(minute));
  return { name, wallOf, instantOf, changeOn, existing };
};

/** Read here and not by `Date.parse`, which takes other forms in Safari than on the server. */
const TIME = /^(\d{4}-\d\d-\d\d)[T ](\d\d):(\d\d)(?::(\d\d(?:\.\d+)?))?(?:(Z)|([+-])(\d\d):?(\d\d)?)?$/i;

/**
 * A time as an application writes it: an instant, a wall time in the calendar's zone, or a day (its first minute).
 * `instant` is the exact moment when the application gave one. Never read in the device's own zone.
 */
export const readTime = (value: Date | string, zone: Zone): { minute: WallMinute; instant?: number; dayOnly: boolean } | undefined => {
  if (typeof value === "string") {
    if (/^\d{4}-\d\d-\d\d$/.test(value)) {
      const day = dayOfKey(value);
      return Number.isNaN(day) ? undefined : { minute: day * DAY_MINUTES, dayOnly: true };
    }
    const [, key, hours, minutes, seconds = "0", utc, sign, offsetHours, offsetMinutes = "0"] = TIME.exec(value) ?? [];
    const day = dayOfKey(key ?? "");
    if (Number.isNaN(day) || Number(hours) > 23 || Number(minutes) > 59) return undefined;
    const wall = day * DAY_MINUTES + Number(hours) * 60 + Number(minutes);
    if (!utc && !sign) return { minute: zone.existing(wall), dayOnly: false };
    const offset = utc ? 0 : (sign === "-" ? -1 : 1) * (Number(offsetHours) * 60 + Number(offsetMinutes));
    return readTime(new Date((wall - offset) * 60_000 + Math.floor(Number(seconds) * 1000)), zone);
  }
  const instant = value.getTime();
  // far outside of what `Intl` and a four-digit year can name, an entry has no place in a calendar
  if (!Number.isFinite(instant) || Math.abs(instant) > 8e13) return undefined;
  return { minute: zone.wallOf(instant), instant, dayOnly: false };
};

/** The day of a place or a range from outside, or nothing when it is not a day. */
export const readDay = (key: string | undefined): Day | undefined => {
  const day = dayOfKey(key ?? "");
  return Number.isNaN(day) || keyOfDay(day) !== key ? undefined : day;
};
