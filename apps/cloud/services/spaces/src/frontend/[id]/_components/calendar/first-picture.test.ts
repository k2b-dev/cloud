import { describe, expect, test } from "bun:test";
import { dates } from "@k2b/stdlib";
import type { CalendarItem } from "@/contracts";
import { planFirstPicture } from "./first-picture";
import type { CalendarView } from "./types";

const berlin = { timeZone: "Europe/Berlin", locale: "de", firstDayOfWeek: 1 as const };
const loaded = { from: "2026-08-23T22:00:00.000Z", to: "2026-12-13T23:00:00.000Z" };
const plan = (items: readonly CalendarItem[], view: CalendarView, date: Date, first?: string) =>
  planFirstPicture(items, view, date, { loaded, first, dateConfig: berlin });
// Friday, October 9, 2026, in Berlin: the month's grid runs from Monday, September 28, to Sunday, November 8.
const friday = new Date("2026-10-08T22:00:00Z");

const item = (id: string, times: Partial<CalendarItem>): CalendarItem => ({
  id,
  spaceId: "spc_1",
  spaceName: "Team",
  spaceColor: "#3b82f6",
  title: id,
  descriptionPreview: null,
  location: null,
  url: null,
  startsAt: null,
  endsAt: null,
  allDay: false,
  deadline: null,
  deadlineAllDay: false,
  priority: null,
  recurrence: null,
  recurringEventId: null,
  recurrenceId: null,
  columnId: "col_1",
  assignees: [],
  activeBlockerCount: 0,
  ...times,
});
/** An hour from `start` (UTC), as an event. */
const hour = (id: string, start: string) => item(id, { startsAt: start, endsAt: new Date(Date.parse(start) + 3_600_000).toISOString() });
const crowd = (prefix: string, start: string, count: number) =>
  Array.from({ length: count }, (_, index) => hour(`${prefix}-${index}`, start));
const ids = (items: readonly CalendarItem[]) => items.map((entry) => entry.id).sort();

describe("a Spaces calendar's first picture (#4487)", () => {
  test("the week carries every entry of its seven days and none of the window around them", () => {
    const items = [
      hour("sunday-before", "2026-10-04T08:00:00Z"),
      hour("monday", "2026-10-05T08:00:00Z"),
      ...crowd("thursday", "2026-10-08T08:00:00Z", 12),
      hour("sunday", "2026-10-11T08:00:00Z"),
      hour("monday-after", "2026-10-12T08:00:00Z"),
    ];
    const picture = plan(items, "week", friday);
    // the phone's week agenda lists every entry of the week, so no day is cut
    expect(picture.omittedByDay).toBeUndefined();
    expect(ids(picture.items)).toEqual(ids(items.filter((entry) => !entry.id.endsWith("-before") && !entry.id.endsWith("-after"))));
  });

  test("the month cuts a crowded day to what its cell draws and counts the rest", () => {
    const busy = crowd("tuesday", "2026-10-20T08:00:00Z", 30);
    const items = [...busy, hour("quiet", "2026-10-21T08:00:00Z"), hour("next-month", "2026-11-20T09:00:00Z")];
    const picture = plan(items, "month", friday);
    const kept = picture.items.filter((entry) => entry.id.startsWith("tuesday-")).length;
    expect(kept).toBe(16);
    // what the day draws and its "+N" together are the whole day
    expect(picture.omittedByDay).toEqual({ "2026-10-20": busy.length - kept });
    expect(picture.items.map((entry) => entry.id)).toContain("quiet");
    expect(picture.items.map((entry) => entry.id)).not.toContain("next-month");
  });

  test("the month keeps every entry of the chosen day, which the phone lists", () => {
    const chosen = crowd("friday", "2026-10-09T08:00:00Z", 30);
    const thursday = crowd("thursday", "2026-10-08T08:00:00Z", 30);
    const picture = plan([...thursday, ...chosen], "month", friday);
    expect(picture.items.filter((entry) => entry.id.startsWith("friday-"))).toHaveLength(chosen.length);
    // the day before it is cut like any other
    expect(Object.keys(picture.omittedByDay ?? {})).toEqual(["2026-10-08"]);
  });

  test("the day view carries its whole day, however many entries overlap", () => {
    const overlapping = crowd("ten", "2026-10-09T08:00:00Z", 10);
    const allDay = item("all-day", { startsAt: "2026-10-08T22:00:00Z", endsAt: "2026-10-09T22:00:00Z", allDay: true });
    const deadline = item("deadline", { deadline: "2026-10-09T12:00:00Z" });
    const other = hour("saturday", "2026-10-10T08:00:00Z");
    const picture = plan([...overlapping, allDay, deadline, other], "day", friday);
    // a cut would put "+N" at the day's head and narrow the lanes once the window is in
    expect(picture).toEqual({
      items: [...overlapping, allDay, deadline],
      range: { from: "2026-10-08T22:00:00.000Z", to: "2026-10-09T22:00:00.000Z" },
    });
  });

  test("a quiet month carries its grid's entries whole, and the year carries everything", () => {
    const items = [hour("first", "2026-09-28T08:00:00Z"), hour("last", "2026-11-08T08:00:00Z"), hour("after", "2026-11-09T08:00:00Z")];
    expect(plan(items, "month", friday)).toEqual({
      items: items.slice(0, 2),
      range: { from: "2026-09-27T22:00:00.000Z", to: "2026-11-08T23:00:00.000Z" },
    });
    expect(plan(items, "year", friday)).toEqual({ items, range: loaded });
  });

  // The week of October 19, 2026, holds the day the clocks go back; the week of December 28 crosses New Year.
  test.each([
    ["2weeks", "2026-10-21", "2026-10-19", "2026-11-01"],
    ["3weeks", "2026-10-21", "2026-10-19", "2026-11-08"],
    ["4weeks", "2026-10-25", "2026-10-19", "2026-11-15"],
    ["2weeks", "2027-01-01", "2026-12-28", "2027-01-10"],
    ["3weeks", "2026-12-31", "2026-12-28", "2027-01-17"],
    ["4weeks", "2027-01-03", "2026-12-28", "2027-01-24"],
  ] as const)("%s of %s carries every entry from %s to %s and none around them", (view, day, first, last) => {
    const at = (key: string, time: string) => dates.zonedDateTimeToInstant(`${key}T${time}`, berlin.timeZone);
    const shift = (key: string, days: number) => new Date(Date.parse(`${key}T00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    const shown = [hour("first", at(first, "00:00")), ...crowd("crowded", at(day, "10:00"), 30), hour("last", at(last, "22:00"))];
    const around = [hour("before", at(shift(first, -1), "22:00")), hour("after", at(shift(last, 1), "08:00"))];
    const picture = plan([...shown, ...around], view, dates.parseCalendarDate(day, berlin));
    // the cells are taller than the month's, so no crowded day is cut
    expect(picture.omittedByDay).toBeUndefined();
    expect(picture.items).toEqual(shown);
    expect(picture.range).toEqual({ from: at(first, "00:00"), to: at(shift(last, 1), "00:00") });
  });

  test("the list carries its first twelve days with entries, however far apart, and nothing before its date", () => {
    const start = dates.parseCalendarDate("2026-10-24", berlin);
    const every = (index: number) => dates.addDays(start, index * 3, berlin);
    // every third day has an entry, across the clock change; the running event stands once, on the list's first day
    const items = Array.from({ length: 18 }, (_, index) =>
      hour(`day-${index}`, new Date(every(index).getTime() + 36_000_000).toISOString()),
    );
    const running = item("running", { startsAt: "2026-10-20T08:00:00Z", endsAt: "2026-11-20T08:00:00Z" });
    const past = hour("past", "2026-10-23T08:00:00Z");
    const picture = plan([past, running, ...items], "list", start);
    expect(picture.items).toEqual([running, ...items.slice(0, 12)]);
    // The days after the last one it carries were read, but are not in it, so they count as not loaded.
    expect(picture.range.to).toBe(dates.addDays(every(11), 1, berlin).toISOString());
    // with fewer days than that it carries all it has
    expect(plan([past, ...items.slice(0, 3)], "list", start).items).toEqual(items.slice(0, 3));
  });

  test("a month someone rolled on begins with the first day its address names", () => {
    const picture = plan([hour("before", "2026-10-18T08:00:00Z"), hour("first", "2026-10-19T08:00:00Z")], "month", friday, "2026-10-19");
    expect(picture.range).toEqual({ from: "2026-10-18T22:00:00.000Z", to: "2026-11-29T23:00:00.000Z" });
    expect(ids(picture.items)).toEqual(["first"]);
  });

  test("bars come before what has a time, and less than a day counts on its first day alone", () => {
    const bar = item("bar", { startsAt: "2026-10-18T22:00:00Z", endsAt: "2026-10-21T22:00:00Z", allDay: true });
    const night = item("night", { startsAt: "2026-10-20T20:00:00Z", endsAt: "2026-10-20T23:30:00Z" });
    const picture = plan([...crowd("tuesday", "2026-10-20T08:00:00Z", 20), night, bar], "month", friday);
    expect(ids(picture.items)).toContain("bar");
    // twenty and the night make twenty-one with a time, of which fifteen stand below the bar
    expect(picture.omittedByDay).toEqual({ "2026-10-20": 6 });
  });
});
