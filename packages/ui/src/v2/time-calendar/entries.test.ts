import { expect, test } from "bun:test";
import { DAY_MINUTES, dayOfKey, keyOfDay } from "./days";
import { changedTimes, createIndex, type Entry, movedBy, readEntry, timesOf } from "./entries";
import type { TimeCalendarEvent } from "./types";
import { createZone } from "./zone";

const berlin = createZone("Europe/Berlin");
const read = (event: Partial<TimeCalendarEvent> & Pick<TimeCalendarEvent, "start">, zone = berlin): Entry => {
  const entry = readEntry({ id: "a", title: "Review", ...event }, zone);
  if (!entry) throw new Error("not read");
  return entry;
};
const days = (entry: Entry) => [entry.bar ? "bar" : "row", keyOfDay(entry.first), keyOfDay(entry.last), keyOfDay(entry.until)].join(" ");

test("the end of a whole day is the midnight after it, however it is written", () => {
  expect(days(read({ start: "2027-03-08", end: "2027-03-13" }))).toBe("bar 2027-03-08 2027-03-12 2027-03-12");
  expect(days(read({ start: "2027-03-08" }))).toBe("bar 2027-03-08 2027-03-08 2027-03-08");
  expect(days(read({ start: "2027-03-08", end: "2027-03-08" }))).toBe("bar 2027-03-08 2027-03-08 2027-03-08");
  // as instants, over both changes of the clocks
  const spring = { allDay: true, start: "2027-03-27T23:00:00Z", end: "2027-03-28T22:00:00Z" };
  expect(days(read(spring))).toBe("bar 2027-03-28 2027-03-28 2027-03-28");
  const autumn = { allDay: true, start: "2027-10-29T22:00:00Z", end: "2027-10-31T23:00:00Z" };
  expect(days(read(autumn))).toBe("bar 2027-10-30 2027-10-31 2027-10-31");
});

test("where a day begins at 01:00, an end at that hour still closes the day before", () => {
  const beirut = createZone("Asia/Beirut");
  const event = { start: "2027-03-26", end: "2027-03-28", allDay: true };
  const entry = read(event, beirut);
  expect(days(entry)).toBe("bar 2027-03-26 2027-03-27 2027-03-27");
  const { start, end } = timesOf(entry, beirut);
  expect(days(read({ allDay: true, start, end }, beirut))).toBe(days(entry));
  expect(days(read({ start: "2027-03-27T20:00", end }, beirut))).toBe("row 2027-03-27 2027-03-27 2027-03-27");
});

test("a bar begins at 24 hours; a night stands at its first day and touches the second", () => {
  expect(days(read({ start: "2027-03-08T22:00", end: "2027-03-09T01:30" }))).toBe("row 2027-03-08 2027-03-08 2027-03-09");
  expect(days(read({ start: "2027-03-08T22:00", end: "2027-03-09T00:00" }))).toBe("row 2027-03-08 2027-03-08 2027-03-08");
  expect(days(read({ start: "2027-03-08T10:00", end: "2027-03-09T10:00" }))).toBe("bar 2027-03-08 2027-03-09 2027-03-09");
});

test("without an end an event keeps to its day, and a task takes no time at all", () => {
  const late = read({ start: "2027-03-08T23:40" });
  expect([late.to - late.from, late.clockEnd, days(late)]).toEqual([20, undefined, "row 2027-03-08 2027-03-08 2027-03-08"]);
  const task = read({ kind: "task", start: "2027-03-08T09:00", end: "2027-03-09T12:00" });
  expect([task.to - task.from, days(task)]).toEqual([0, "row 2027-03-08 2027-03-08 2027-03-08"]);
  expect(days(read({ kind: "task", start: "2027-03-08", end: "2027-03-20" }))).toBe("bar 2027-03-08 2027-03-08 2027-03-08");
});

test("an end before the start on the clock keeps its real length in the double hour, and the least one when it is wrong", () => {
  const double = read({ start: "2027-10-31T00:45:00Z", end: "2027-10-31T01:15:00Z" });
  expect([double.from % DAY_MINUTES, double.to - double.from, (double.clockEnd ?? 0) % DAY_MINUTES]).toEqual([165, 30, 135]);
  const wrong = read({ start: "2027-03-08T10:00", end: "2027-03-08T09:00" });
  expect(wrong.to - wrong.from).toBe(15);
});

test("moving keeps the time and the length on the clock across a change of the clocks", () => {
  const entry = read({ start: "2027-03-27T09:00", end: "2027-03-27T10:30" });
  const { start, end } = timesOf(movedBy(entry, DAY_MINUTES, entry.to - entry.from, berlin), berlin);
  expect([start.toISOString(), end.toISOString()]).toEqual(["2027-03-28T07:00:00.000Z", "2027-03-28T08:30:00.000Z"]);
  const early = movedBy(read({ start: "2027-03-27T02:30", end: "2027-03-27T03:30" }), DAY_MINUTES, 60, berlin);
  expect([early.from % DAY_MINUTES, early.to % DAY_MINUTES]).toEqual([180, 240]);
  const whole = timesOf(movedBy(read({ start: "2027-03-27", end: "2027-03-29" }), DAY_MINUTES, 2 * DAY_MINUTES, berlin), berlin);
  expect([whole.start.toISOString(), whole.end.toISOString()]).toEqual(["2027-03-27T23:00:00.000Z", "2027-03-29T22:00:00.000Z"]);
});

test("an edge nobody moved comes back as the very instant it was, also in the second pass of a double hour", () => {
  const entry = read({ start: "2027-10-31T01:30:00Z", end: "2027-10-31T03:00:00Z" });
  const longer = changedTimes(entry, { from: entry.from, to: entry.to + 30, allDay: false }, berlin);
  expect([longer.start.toISOString(), longer.end.toISOString()]).toEqual(["2027-10-31T01:30:00.000Z", "2027-10-31T03:30:00.000Z"]);
});

const options = { zone: berlin, weekStart: 1, locale: "en" } as const;
const index = (events: TimeCalendarEvent[], before?: ReturnType<typeof createIndex>) => createIndex(events, options, before);

test("the index finds the entries of a week and a day, in order, also those that began long before", () => {
  const found = index([
    { id: "late", title: "Late", start: "2027-03-10T17:00" },
    { id: "span", title: "Span", start: "1980-01-01", end: "2090-01-01" },
    { id: "short", title: "Short", start: "2027-03-08", end: "2027-03-10" },
    { id: "long", title: "Long", start: "2027-03-08", end: "2027-03-20" },
    { id: "night", title: "Night", start: "2027-03-09T22:00", end: "2027-03-10T02:00" },
    { id: "two", title: "Item 10", start: "2027-03-10T09:00", end: "2027-03-10T10:00" },
    { id: "one", title: "Item 9", start: "2027-03-10T09:00", end: "2027-03-10T10:00" },
    { id: "bad", title: "Bad", start: "never" },
  ]);
  const ids = (entries: readonly Entry[]) => entries.map((entry) => entry.id).join(" ");
  const wednesday = dayOfKey("2027-03-10");
  expect(ids(found.week(wednesday))).toBe("span long short night one two late");
  expect(ids(found.day(wednesday))).toBe("span long night one two late");
  expect(ids(found.week(wednesday + 7))).toBe("span long");
  expect(ids(found.week(wednesday + 700))).toBe("span");
  expect(ids(found.between(wednesday, wednesday + 7))).toBe("span long night one two late");
  expect(found.get("bad")).toBeUndefined();
});

test("data that arrives again changes no week, and one changed event only its own", () => {
  const events = (moved = 10): TimeCalendarEvent[] => [
    { id: "a", title: "A", start: new Date("2027-03-08T08:00Z"), lines: ["Hall 2"] },
    { id: "b", title: "B", start: `2027-03-16T${moved}:00` },
    { id: "c", title: "C", start: "2027-01-01", end: "2032-01-01" },
  ];
  const first = index(events());
  const [one, two] = [dayOfKey("2027-03-08"), dayOfKey("2027-03-16")];
  const [weekOne, weekTwo] = [first.week(one), first.week(two)];
  const again = index(events(), first);
  expect(again.week(one)).toBe(weekOne);
  expect(again.week(two)).toBe(weekTwo);
  const changed = index(events(11), again);
  expect(changed.week(one)).toBe(weekOne);
  expect(changed.week(two)).not.toBe(weekTwo);
  expect(changed.get("a")).toBe(first.get("a"));
});
