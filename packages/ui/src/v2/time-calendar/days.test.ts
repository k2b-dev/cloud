import { expect, test } from "bun:test";
import {
  addMonths,
  columnOf,
  dayOfKey,
  firstOfMonth,
  keyOfDay,
  monthLength,
  monthOfDay,
  partsOfDay,
  startOfWeek,
  weekNumberOf,
} from "./days";

test("days and dates agree with the calendar over four hundred years, in both directions", () => {
  for (let day = dayOfKey("1890-01-01"); day <= dayOfKey("2290-01-01"); day++) {
    const date = new Date(day * 86_400_000);
    const [year, month, inMonth] = partsOfDay(day);
    if (year !== date.getUTCFullYear() || month !== date.getUTCMonth() || inMonth !== date.getUTCDate()) throw new Error(`day ${day}`);
    if (columnOf(day, 0) !== date.getUTCDay() || dayOfKey(keyOfDay(day)) !== day) throw new Error(keyOfDay(day));
    if (inMonth === 1 && firstOfMonth(monthOfDay(day)) !== day) throw new Error(`first of ${keyOfDay(day)}`);
  }
});

test("a text that is no day is not taken for the next one that exists", () => {
  for (const key of ["2027-02-29", "2027-04-31", "2027-13-01", "2027-00-10", "2027-1-1", "", "2027-03-101"])
    expect(dayOfKey(key)).toBeNaN();
  expect(keyOfDay(dayOfKey("2028-02-29"))).toBe("2028-02-29");
});

test("a 31st goes to the last day of a shorter month", () => {
  const later = (key: string, months: number) => keyOfDay(addMonths(dayOfKey(key), months));
  expect([
    later("2027-01-31", 1),
    later("2028-01-31", 1),
    later("2027-03-31", -1),
    later("2027-08-31", 13),
    later("2027-12-31", 2),
  ]).toEqual(["2027-02-28", "2028-02-29", "2027-02-28", "2028-09-30", "2028-02-29"]);
  expect(monthLength(monthOfDay(dayOfKey("2028-02-01")))).toBe(29);
});

test("weeks begin on the chosen day and take their number from their Thursday, also in a year with 53 of them", () => {
  const number = (key: string, start: 0 | 1) => weekNumberOf(dayOfKey(key), start);
  expect(keyOfDay(startOfWeek(dayOfKey("2027-03-14"), 1))).toBe("2027-03-08");
  expect(keyOfDay(startOfWeek(dayOfKey("2027-03-14"), 0))).toBe("2027-03-14");
  expect([number("2026-12-28", 1), number("2027-01-03", 1), number("2027-01-04", 1)]).toEqual([53, 53, 1]);
  // A row that begins on a Sunday carries the number of the six days that follow.
  expect([number("2026-12-27", 0), number("2027-01-02", 0), number("2027-01-03", 0)]).toEqual([53, 53, 1]);
  expect([number("2024-12-30", 1), number("2021-01-01", 1)]).toEqual([1, 53]);
});
