import { expect, test } from "bun:test";
import { dayOfKey, keyOfDay } from "./days";
import { createIndex } from "./entries";
import { listDays } from "./list-days";
import type { TimeCalendarEvent } from "./types";
import { createZone } from "./zone";

const event = (id: string, start: string, end: string): TimeCalendarEvent => ({ id, title: id, start, end });
const listed = (events: TimeCalendarEvent[], from: string, to: string, weekStart: 0 | 1 = 1) => {
  const index = createIndex(events, { zone: createZone("Europe/Berlin"), weekStart, locale: "en" });
  return [...listDays(index, dayOfKey(from), dayOfKey(to))].map(([day, entries]) => [keyOfDay(day), entries.map(({ id }) => id).join(" ")]);
};

test("every entry stands once, on its first day or on the first of the list, and other days are left out", () => {
  const events = [
    event("over", "2027-03-01", "2027-03-10"),
    event("running", "2027-02-20", "2027-04-20"),
    event("ends-today", "2027-03-08", "2027-03-11"),
    event("night", "2027-03-09T22:30", "2027-03-10T01:00"),
    event("today", "2027-03-10T09:00", "2027-03-10T10:00"),
    event("sunday", "2027-03-14T09:00", "2027-03-14T10:00"),
    event("next-bar", "2027-03-13", "2027-03-20"),
    event("last", "2027-03-31T09:00", "2027-03-31T10:00"),
    event("too-late", "2027-04-01", "2027-04-02"),
  ];
  for (const weekStart of [0, 1] as const) {
    expect(listed(events, "2027-03-10", "2027-04-01", weekStart)).toEqual([
      ["2027-03-10", "running ends-today night today"],
      ["2027-03-13", "next-bar"],
      ["2027-03-14", "sunday"],
      ["2027-03-31", "last"],
    ]);
  }
  expect(listed([], "2027-03-10", "2027-04-01")).toEqual([]);
});
