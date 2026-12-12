import { describe, expect, test } from "bun:test";
import type { CalendarEvent } from "./Calendar";
import { buildDays } from "./calendar-days";
import { monthItems, normalizeEvents, timeEntries } from "./calendar-events";

// #1007: the month painted an entry that ends at midnight, or a deadline late in a day, on the next day as well.
const context = { timeZone: "Europe/Berlin", firstDayOfWeek: 1 as const };
const cases: Array<[string, CalendarEvent, string, string]> = [
  [
    "a range that ends at midnight",
    { id: "a", title: "Late show", start: "2026-09-30T23:30:00+02:00", end: "2026-10-01T00:00:00+02:00" },
    "2026-09-30",
    "2026-09-30",
  ],
  [
    "a timed day from midnight to midnight",
    { id: "b", title: "Shift", start: "2026-09-30T00:00:00+02:00", end: "2026-10-01T00:00:00+02:00" },
    "2026-09-30",
    "2026-09-30",
  ],
  [
    "two nights that end at midnight",
    { id: "c", title: "Fair", start: "2026-09-29T22:00:00+02:00", end: "2026-10-01T00:00:00+02:00" },
    "2026-09-29",
    "2026-09-30",
  ],
  [
    "an all-day deadline at 23:59",
    { id: "d", title: "Hand in", start: "2026-09-30T23:59:00+02:00", end: "2026-09-30T23:59:00+02:00", allDay: true, display: "marker" },
    "2026-09-30",
    "2026-09-30",
  ],
  [
    "a timed deadline at 23:30",
    { id: "e", title: "Pay", start: "2026-09-30T23:30:00+02:00", end: "2026-09-30T23:30:00+02:00", display: "marker" },
    "2026-09-30",
    "2026-09-30",
  ],
  [
    "a moment at 23:30",
    { id: "f", title: "Call", start: "2026-09-30T23:30:00+02:00", end: "2026-09-30T23:30:00+02:00" },
    "2026-09-30",
    "2026-09-30",
  ],
  ["an entry without an end at 23:30", { id: "g", title: "Note", start: "2026-09-30T23:30:00+02:00" }, "2026-09-30", "2026-09-30"],
  // Unchanged: an all-day range ends before its exclusive end date, and a range past midnight reaches the next day.
  ["an all-day range", { id: "h", title: "Trip", start: "2026-09-29", end: "2026-10-01", allDay: true }, "2026-09-29", "2026-09-30"],
  [
    "a range past midnight",
    { id: "i", title: "Night", start: "2026-09-30T23:00:00+02:00", end: "2026-10-01T01:00:00+02:00" },
    "2026-09-30",
    "2026-10-01",
  ],
];

describe("the month's days of an entry", () => {
  test.each(cases)("%s", (_, event, firstKey, lastKey) => {
    const [item] = monthItems(normalizeEvents([event], context));
    expect({ firstKey: item!.firstKey, lastKey: item!.lastKey, days: [...item!.days.keys()] }).toEqual({
      firstKey,
      lastKey,
      days: firstKey === lastKey ? [firstKey] : [firstKey, lastKey],
    });
  });

  test("a deadline keeps its one time, and a range ending at midnight keeps its end", () => {
    const [deadline, show] = [cases[4]![1], cases[0]![1]].map((event) => monthItems(normalizeEvents([event], context))[0]!.event);
    expect(deadline!.endDate.getTime()).toBe(deadline!.startDate.getTime());
    expect(show!.endDate.toISOString()).toBe("2026-09-30T22:00:00.000Z");
  });

  test("the week already kept these entries off the next day, and still does", () => {
    const days = buildDays(
      "2026-09-28",
      "2026-10-04",
      timeEntries(
        cases.slice(0, 7).map(([, event]) => event),
        context,
      ),
      [6, 22],
      context,
    );
    const next = days.get("2026-10-01")!;
    expect([...next.bands, ...next.markers, ...next.spans]).toEqual([]);
  });
});
