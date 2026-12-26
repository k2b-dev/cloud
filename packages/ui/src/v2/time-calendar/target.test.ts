import { describe, expect, test } from "bun:test";
import { DAY_MINUTES, dayOfKey, dayOfMinute, keyOfDay } from "./days";
import { type Entry, readEntry } from "./entries";
import { type Aim, type Hold, halfHour, nudged, offsetIn, oneHour, type Times, targetOf } from "./target";
import type { TimeCalendarEvent } from "./types";
import { createZone } from "./zone";

const zone = createZone("Europe/Berlin");
const entryOf = (event: Partial<TimeCalendarEvent> & { start: string }): Entry => readEntry({ id: "a", title: "A", ...event }, zone)!;
const at = (key: string, minute?: number): Aim => ({ day: dayOfKey(key), ...(minute !== undefined && { minute }) });
const clock = (minute: number) => {
  const rest = minute - dayOfMinute(minute) * DAY_MINUTES;
  return `${keyOfDay(dayOfMinute(minute))} ${String(Math.floor(rest / 60)).padStart(2, "0")}:${String(rest % 60).padStart(2, "0")}`;
};
const said = ({ from, to, allDay }: Times) => `${clock(from)} – ${clock(to)}${allDay ? " all day" : ""}`;
const move = (entry: Entry, by: "days" | "minutes", from: Aim, to: Aim) =>
  said(targetOf({ kind: "move", by, entry, offset: offsetIn(entry, by, from) }, to, zone));
const pull = (kind: "start" | "end", by: "days" | "minutes", entry: Entry, to: Aim) => said(targetOf({ kind, by, entry }, to, zone));

describe("moving by days", () => {
  test("holds an entry at the day where it was taken", () => {
    const fair = entryOf({ start: "2027-03-10", end: "2027-03-13" });
    expect(move(fair, "days", at("2027-03-12"), at("2027-03-19"))).toBe("2027-03-17 00:00 – 2027-03-20 00:00 all day");
    expect(move(fair, "days", at("2027-03-01"), at("2027-03-19"))).toBe("2027-03-19 00:00 – 2027-03-22 00:00 all day");
  });
  test("keeps the time and the length, also across a change of the clocks", () => {
    const call = entryOf({ start: "2027-03-26T09:30", end: "2027-03-26T10:15" });
    expect(move(call, "days", at("2027-03-26"), at("2027-03-29"))).toBe("2027-03-29 09:30 – 2027-03-29 10:15");
    const night = entryOf({ start: "2027-03-26T22:00", end: "2027-03-27T06:00" });
    expect(move(night, "days", at("2027-03-26"), at("2027-03-27"))).toBe("2027-03-27 22:00 – 2027-03-28 06:00");
  });
  test("a start that the clock leaves out goes behind the gap", () => {
    const early = entryOf({ start: "2027-03-27T02:30", end: "2027-03-27T03:30" });
    expect(move(early, "days", at("2027-03-27"), at("2027-03-28"))).toBe("2027-03-28 03:00 – 2027-03-28 04:00");
  });
});

describe("moving by minutes", () => {
  const call = entryOf({ start: "2027-03-10T09:30", end: "2027-03-10T10:15" });
  test("goes in quarters of an hour from where it was taken", () => {
    expect(move(call, "minutes", at("2027-03-10", 580), at("2027-03-11", 700))).toBe("2027-03-11 11:30 – 2027-03-11 12:15");
    expect(move(call, "minutes", at("2027-03-10", 580), at("2027-03-10", 586))).toBe("2027-03-10 09:30 – 2027-03-10 10:15");
  });
  test("what fits into a day stays in it", () => {
    expect(move(call, "minutes", at("2027-03-10", 570), at("2027-03-10", 1440))).toBe("2027-03-10 23:15 – 2027-03-11 00:00");
    expect(move(call, "minutes", at("2027-03-10", 615), at("2027-03-10", 0))).toBe("2027-03-10 00:00 – 2027-03-10 00:45");
    const night = entryOf({ start: "2027-03-10T22:00", end: "2027-03-11T02:00" });
    expect(move(night, "minutes", at("2027-03-10", 1380), at("2027-03-10", 1435))).toBe("2027-03-10 23:00 – 2027-03-11 03:00");
  });
  test("a task keeps no length and never lands on the next midnight", () => {
    const task = entryOf({ kind: "task", start: "2027-03-10T09:30" });
    expect(move(task, "minutes", at("2027-03-10", 570), at("2027-03-10", 1440))).toBe("2027-03-10 23:45 – 2027-03-10 23:45");
  });
});

describe("another length", () => {
  const fair = entryOf({ start: "2027-03-10", end: "2027-03-13" });
  test("follows the pointer in whole days and keeps one", () => {
    expect(pull("end", "days", fair, at("2027-03-16"))).toBe("2027-03-10 00:00 – 2027-03-17 00:00 all day");
    expect(pull("end", "days", fair, at("2027-03-01"))).toBe("2027-03-10 00:00 – 2027-03-11 00:00 all day");
    expect(pull("start", "days", fair, at("2027-03-08"))).toBe("2027-03-08 00:00 – 2027-03-13 00:00 all day");
    expect(pull("start", "days", fair, at("2027-03-20"))).toBe("2027-03-12 00:00 – 2027-03-13 00:00 all day");
  });
  test("a bar with times keeps both of them", () => {
    const trip = entryOf({ start: "2027-03-10T14:00", end: "2027-03-12T10:00" });
    expect(pull("end", "days", trip, at("2027-03-14"))).toBe("2027-03-10 14:00 – 2027-03-14 10:00");
    expect(pull("end", "days", trip, at("2027-03-09"))).toBe("2027-03-10 14:00 – 2027-03-10 14:15");
    expect(pull("start", "days", trip, at("2027-03-13"))).toBe("2027-03-12 09:45 – 2027-03-12 10:00");
  });
  test("goes in quarters of an hour, keeps one, and ends with its day", () => {
    const call = entryOf({ start: "2027-03-10T09:30", end: "2027-03-10T10:15" });
    expect(pull("end", "minutes", call, at("2027-03-12", 719))).toBe("2027-03-10 09:30 – 2027-03-10 12:00");
    expect(pull("end", "minutes", call, at("2027-03-10", 0))).toBe("2027-03-10 09:30 – 2027-03-10 09:45");
    expect(pull("end", "minutes", call, at("2027-03-10", 1440))).toBe("2027-03-10 09:30 – 2027-03-11 00:00");
    expect(pull("start", "minutes", call, at("2027-03-10", 1200))).toBe("2027-03-10 10:00 – 2027-03-10 10:15");
    expect(pull("start", "minutes", call, at("2027-03-10", 0))).toBe("2027-03-10 00:00 – 2027-03-10 10:15");
  });
  test("an end at midnight counts to the day before it", () => {
    const late = entryOf({ start: "2027-03-10T22:00", end: "2027-03-11T00:00" });
    expect(pull("end", "minutes", late, at("2027-03-10", 1380))).toBe("2027-03-10 22:00 – 2027-03-10 23:00");
  });
});

describe("a new one", () => {
  const fresh = (hold: Hold, to: Aim) => said(targetOf(hold, to, zone));
  test("covers the days in either direction", () => {
    const hold: Hold = { kind: "new", by: "days", day: dayOfKey("2027-03-17") };
    expect(fresh(hold, at("2027-03-23"))).toBe("2027-03-17 00:00 – 2027-03-24 00:00 all day");
    expect(fresh(hold, at("2027-03-15"))).toBe("2027-03-15 00:00 – 2027-03-18 00:00 all day");
  });
  test("covers the time in either direction within its day", () => {
    const hold: Hold = { kind: "new", by: "minutes", from: dayOfKey("2027-03-17") * DAY_MINUTES + 600 };
    expect(fresh(hold, at("2027-03-19", 652))).toBe("2027-03-17 10:00 – 2027-03-17 10:45");
    expect(fresh(hold, at("2027-03-17", 601))).toBe("2027-03-17 10:00 – 2027-03-17 10:15");
    expect(fresh(hold, at("2027-03-17", 550))).toBe("2027-03-17 09:00 – 2027-03-17 10:15");
    expect(fresh(hold, at("2027-03-17", 1440))).toBe("2027-03-17 10:00 – 2027-03-18 00:00");
  });
  test("from outside it takes the whole day, or its length from a time on", () => {
    const hold: Hold = { kind: "incoming", minutes: 45, task: false };
    expect(fresh(hold, at("2027-03-17"))).toBe("2027-03-17 00:00 – 2027-03-18 00:00 all day");
    expect(fresh(hold, at("2027-03-17", 608))).toBe("2027-03-17 10:15 – 2027-03-17 11:00");
    expect(fresh(hold, at("2027-03-17", 1440))).toBe("2027-03-17 23:15 – 2027-03-18 00:00");
    expect(fresh({ ...hold, task: true }, at("2027-03-17", 608))).toBe("2027-03-17 10:15 – 2027-03-17 10:15");
  });
  test("one hour begins on the half hour and stays in its day", () => {
    const day = dayOfKey("2027-03-17") * DAY_MINUTES;
    expect(said(oneHour(day + halfHour(629), zone))).toBe("2027-03-17 10:00 – 2027-03-17 11:00");
    expect(said(oneHour(day + halfHour(1439), zone))).toBe("2027-03-17 23:00 – 2027-03-18 00:00");
    expect(said(oneHour(dayOfKey("2027-03-28") * DAY_MINUTES + 150, zone))).toBe("2027-03-28 03:00 – 2027-03-28 04:00");
  });
});

test("Alt and an arrow move by a day, a week or a quarter of an hour", () => {
  const call = entryOf({ start: "2027-03-10T09:30", end: "2027-03-10T10:15" });
  const press = (key: string, hours = false, end = false) => {
    const next = nudged(call, key, { hours, end }, zone);
    return next && said(next);
  };
  expect(press("ArrowRight")).toBe("2027-03-11 09:30 – 2027-03-11 10:15");
  expect(press("ArrowUp")).toBe("2027-03-03 09:30 – 2027-03-03 10:15");
  expect(press("ArrowUp", true)).toBe("2027-03-10 09:15 – 2027-03-10 10:00");
  expect(press("ArrowDown", true, true)).toBe("2027-03-10 09:30 – 2027-03-10 10:30");
  expect(press("ArrowLeft", true, true)).toBeUndefined();
  const fair = entryOf({ start: "2027-03-10", end: "2027-03-13" });
  expect(said(nudged(fair, "ArrowDown", { hours: true, end: false }, zone)!)).toBe("2027-03-17 00:00 – 2027-03-20 00:00 all day");
});
