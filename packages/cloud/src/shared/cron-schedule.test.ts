import { expect, test } from "bun:test";
import { normalizeCronSchedule, visitCronDaySlots } from "./cron-schedule";
import { expandLegacyCronWeekdayRanges } from "./cron-schedule-migration";

const slots = (cron: string, from: string, to: string, timezone = "Europe/Berlin") => {
  const found: string[] = [];
  visitCronDaySlots({ cron, timezone }, new Date(from), new Date(to), (slot) => found.push(slot.toISOString()));
  return found;
};
// Monday, 16 November 2026, as a local Berlin day.
const monday = ["2026-11-15T23:00:00.000Z", "2026-11-16T23:00:00.000Z"] as const;

test("a wildcard weekday plans every day, not Sunday alone", () => {
  // Every 15 minutes from 07:00 to 19:45 local time: 13 hours with 4 starts each.
  const quarter = slots("*/15 7-19 * * *", ...monday);
  expect(quarter).toHaveLength(52);
  expect(quarter[0]).toBe("2026-11-16T06:00:00.000Z");
  expect(quarter.at(-1)).toBe("2026-11-16T18:45:00.000Z");
  expect(slots("0 9 * * *", ...monday)).toEqual(["2026-11-16T08:00:00.000Z"]);
  // An explicit Sunday, as 0 or 7, still plans nothing on a Monday.
  expect(slots("0 9 * * 0", ...monday)).toEqual([]);
  expect(slots("0 9 * * 7", ...monday)).toEqual([]);
  expect(slots("0 9 * * 1-5", ...monday)).toEqual(["2026-11-16T08:00:00.000Z"]);
});

test("descending weekday ranges are rejected before scheduling; explicit wraparound lists retain their slots", () => {
  expect(() => normalizeCronSchedule({ cron: "0 9 * * 5-1", timezone: "UTC" })).toThrow(
    "cron day-of-week ranges must ascend: 5-1; use a comma-separated list across Sunday",
  );
  expect(slots("0 9 * * 5,6,0,1", ...monday)).toEqual(["2026-11-16T08:00:00.000Z"]);
  expect(slots("0 9 * * 1-7", ...monday)).toEqual(["2026-11-16T08:00:00.000Z"]);
});

test("legacy weekday migration preserves wrapped and stepped Sunday semantics", () => {
  for (const [before, after] of [
    ["5-1", "5,6,0,1"],
    ["5-1/2", "5,0"],
    ["6-1/2", "6,0"],
    ["7-1", "0,1"],
    ["5-1,3", "5,6,0,1,3"],
    ["1-7", "1-7"],
    ["5-8", "5-8"],
    ["9-1", "9-1"],
    ["5-1/0", "5-1/0"],
  ]) {
    const migrated = expandLegacyCronWeekdayRanges(`0 9 * * ${before}`);
    expect(migrated).toBe(`0 9 * * ${after}`);
    expect(expandLegacyCronWeekdayRanges(migrated)).toBe(migrated);
  }
});

// Frozen numeric weekday-range branch from cron-schedule.ts at 452c000f43.
// This reference intentionally retains its normalization before stepping.
const legacyWeekdays = (start: number, end: number, step: number) => {
  const first = start === 7 ? 0 : start;
  const last = end === 7 ? 0 : end;
  const days: number[] = [];
  if (start !== end && first > last) {
    for (let day = first; day <= 7; day += step) days.push(day === 7 ? 0 : day);
    for (let day = 0; day <= last; day += step) days.push(day);
  } else {
    for (let day = first; day <= last; day += step) days.push(day === 7 ? 0 : day);
  }
  return [...new Set(days)].sort((a, b) => a - b);
};

const legacyRanges = Array.from({ length: 448 }, (_, index) => {
  const start = Math.floor(index / 56),
    end = Math.floor(index / 7) % 8,
    step = (index % 7) + 1;
  return { range: `${start}-${end}/${step}`, days: legacyWeekdays(start, end, step) };
});
test.each(legacyRanges)("alarm migration preserves the former weekday slots: $range", ({ range, days }) => {
  const cron = expandLegacyCronWeekdayRanges(`0 9 * * ${range}`, { alarmSemantics: "legacy" });
  const weekdays: number[] = [];
  for (let day = 0; day < 7; day++) {
    // Sunday, 22 November 2026 starts this fixed UTC week.
    const from = new Date(Date.UTC(2026, 10, 22 + day, 9));
    visitCronDaySlots({ cron, timezone: "UTC" }, from, new Date(+from + 60_000), () => weekdays.push(day));
  }
  expect(weekdays).toEqual(days);
  expect(expandLegacyCronWeekdayRanges(cron, { alarmSemantics: "legacy" })).toBe(cron);
});

test.each([
  ["2-7/2", "2,4,6,0", "2,4,6"],
  ["6-7/2", "6,0", "6"],
  ["0-7/2", "0", "0,2,4,6"],
])("alarm Sunday ranges distinguish stored legacy and new semantics: %s", (range, legacy, current) => {
  expect(expandLegacyCronWeekdayRanges(`0 9 * * ${range}`, { alarmSemantics: "legacy" })).toBe(`0 9 * * ${legacy}`);
  expect(expandLegacyCronWeekdayRanges(`0 9 * * ${range}`, { alarmSemantics: "current" })).toBe(`0 9 * * ${current}`);
  expect(expandLegacyCronWeekdayRanges(`0 9 * * ${range}`)).toBe(`0 9 * * ${range}`);
});
