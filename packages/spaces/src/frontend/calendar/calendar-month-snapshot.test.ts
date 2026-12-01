import { expect, test } from "bun:test";
import { itemKey, type SourcedCalendarItem } from "./calendar-model";
import { projectMonthSnapshot } from "./calendar-month-snapshot";
import { restoreItem } from "./calendar-snapshot";

const event = (id: string, calendarId = "Team01"): SourcedCalendarItem => ({
  type: "event",
  appId: "spaces",
  calendarId,
  id,
  title: id,
  time: { kind: "date", start: "2026-10-10", end: "2026-10-13" },
  location: null,
  status: "confirmed",
  transparency: "busy",
  occurrence: null,
  ref: null,
  open: null,
  version: "1",
});

test("month projection counts unsent identities per day and calendar, never a sent bar again across a week boundary", () => {
  const items = Array.from({ length: 20 }, (_, index) => event(`Event${index}`, index < 18 ? "Team01" : "Team02"));
  const shownIds = items.slice(0, 15).map(itemKey);
  const days = ["2026-10-10", "2026-10-11", "2026-10-12"];
  // The layout selects a bar because it fits in one week row; it remains sent on its days in the other row too.
  const omitted = items.map((item) => ({ id: itemKey(item), days }));
  const answer = projectMonthSnapshot([...items, items[0]!], { shownIds, omitted: [...omitted, omitted[19]!] });
  expect(answer.snapshot.map(restoreItem).map((item) => item.id)).toEqual(items.slice(0, 15).map((item) => item.id));
  expect(answer.omittedByDay).toEqual(Object.fromEntries(days.map((day) => [day, 5])));
  expect(answer.omittedByCalendar).toEqual({
    "spaces:Team01": Object.fromEntries(days.map((day) => [day, 3])),
    "spaces:Team02": Object.fromEntries(days.map((day) => [day, 2])),
  });
});
