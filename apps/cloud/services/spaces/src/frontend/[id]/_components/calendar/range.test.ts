import { describe, expect, test } from "bun:test";
import { dates } from "@k2b/stdlib";
import type { CalendarItem } from "@/contracts";
import {
  CALENDAR_MAX_DAYS,
  calendarBlock,
  calendarBlockDays,
  calendarItemsEnd,
  calendarWindow,
  countCalendarDays,
  holdCalendarDays,
  isBlockLoadingCalendarView,
  isScrollingCalendarView,
  mergeCalendarItems,
} from "./range";

const berlin = { timeZone: "Europe/Berlin", locale: "de", firstDayOfWeek: 1 as const };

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

describe("Spaces calendar day and week ranges", () => {
  test("the day view loads a week before its day and three after it", () => {
    // Friday, October 9, 2026, in Berlin.
    expect(calendarWindow("day", new Date("2026-10-08T22:00:00Z"), berlin)).toEqual({
      from: "2026-10-01T22:00:00.000Z",
      to: "2026-10-30T23:00:00.000Z",
    });
  });

  test("the week view loads the week before and the two after its week", () => {
    expect(calendarWindow("week", new Date("2026-10-08T22:00:00Z"), berlin)).toEqual({
      from: "2026-09-27T22:00:00.000Z",
      to: "2026-10-18T22:00:00.000Z",
    });
  });

  test("loads whole weeks from midnight to midnight across a clock change", () => {
    const range = { from: "2026-10-18T22:00:00.000Z", to: "2026-10-25T23:00:00.000Z" };
    expect(calendarBlock(range, "later", 7, berlin)).toEqual({ from: range.to, to: "2026-11-01T23:00:00.000Z" });
    expect(calendarBlock(range, "earlier", 7, berlin)).toEqual({ from: "2026-10-11T22:00:00.000Z", to: range.from });
  });

  // #1085: at the widest range the next block still loads, and the far edge lets go of as many days, so the reader can
  // go on; the items only those days had go with them.
  test("past the widest range the far edge lets go of a block, in either direction", () => {
    const range = { from: "2025-12-31T23:00:00.000Z", to: "2026-12-26T23:00:00.000Z" };
    const items = [
      item("first-week-task", { deadline: "2026-01-02T15:00:00.000Z" }),
      item("long-event", { startsAt: "2026-01-05T08:00:00.000Z", endsAt: "2026-01-20T09:00:00.000Z" }),
      item("last-week-task", { deadline: "2026-12-24T15:00:00.000Z" }),
    ];
    const later = calendarBlock(range, "later", 7, berlin);
    expect(later).toEqual({ from: range.to, to: "2027-01-02T23:00:00.000Z" });
    const rolled = holdCalendarDays(mergeCalendarItems({ ...range, items }, { ...later, items: [] }, berlin), "later", 7, berlin);
    expect({ from: rolled.from, to: rolled.to }).toEqual({ from: "2026-01-07T23:00:00.000Z", to: "2027-01-02T23:00:00.000Z" });
    expect(rolled.items.map((entry) => entry.id).sort()).toEqual(["last-week-task", "long-event"]);
    expect((Date.parse(rolled.to) - Date.parse(rolled.from)) / 86_400_000).toBeLessThanOrEqual(CALENDAR_MAX_DAYS);

    const earlier = calendarBlock(range, "earlier", 7, berlin);
    expect(earlier).toEqual({ from: "2025-12-24T23:00:00.000Z", to: range.from });
    const back = holdCalendarDays(mergeCalendarItems({ ...range, items }, { ...earlier, items: [] }, berlin), "earlier", 7, berlin);
    expect({ from: back.from, to: back.to }).toEqual({ from: "2025-12-24T23:00:00.000Z", to: "2026-12-19T23:00:00.000Z" });
    expect(back.items.map((entry) => entry.id).sort()).toEqual(["first-week-task", "long-event"]);

    // Within the widest range nothing lets go.
    const narrower = { ...range, to: "2026-12-20T23:00:00.000Z", items };
    const grown = mergeCalendarItems(narrower, { ...calendarBlock(narrower, "later", 7, berlin), items: [] }, berlin);
    expect(holdCalendarDays(grown, "later", 7, berlin)).toBe(grown);
  });

  test("replaces the items a fresh load covered and keeps the others", () => {
    const current = {
      from: "2026-10-07T22:00:00.000Z",
      to: "2026-10-16T22:00:00.000Z",
      items: [
        item("kept-event", { startsAt: "2026-10-12T08:00:00.000Z", endsAt: "2026-10-12T09:00:00.000Z" }),
        item("deleted-task", { deadline: "2026-10-08T15:00:00.000Z" }),
        item("moved-event", { startsAt: "2026-10-08T08:00:00.000Z", endsAt: "2026-10-08T09:00:00.000Z" }),
      ],
    };
    const merged = mergeCalendarItems(current, {
      from: "2026-09-30T22:00:00.000Z",
      to: "2026-10-09T22:00:00.000Z",
      items: [
        item("moved-event", { startsAt: "2026-10-09T08:00:00.000Z", endsAt: "2026-10-09T09:00:00.000Z" }),
        item("early-task", { deadline: "2026-10-01T15:00:00.000Z" }),
      ],
    });
    expect(merged.from).toBe("2026-09-30T22:00:00.000Z");
    expect(merged.to).toBe("2026-10-16T22:00:00.000Z");
    expect(merged.items.map((entry) => entry.id).sort()).toEqual(["early-task", "kept-event", "moved-event"]);
    expect(merged.items.find((entry) => entry.id === "moved-event")?.startsAt).toBe("2026-10-09T08:00:00.000Z");
  });

  test("the loaded days hold the night after the last one until 06:00 on the wall clock, also when the clocks go back", () => {
    // The days up to Friday, October 9: the night runs until 06:00 summer time on Saturday.
    expect(calendarItemsEnd("2026-10-09T22:00:00.000Z", berlin)).toBe("2026-10-10T04:00:00.000Z");
    // The days up to Saturday, October 24: at 03:00 the clocks go back, so the night ends at 06:00 winter time.
    expect(calendarItemsEnd("2026-10-24T22:00:00.000Z", berlin)).toBe("2026-10-25T05:00:00.000Z");
  });

  test("a fresh load also replaces what it covered in the night after its last day", () => {
    const current = {
      from: "2026-09-30T22:00:00.000Z",
      to: "2026-10-16T22:00:00.000Z",
      // Due at 04:00 on Saturday: the night of Friday, October 9.
      items: [item("done-in-the-night", { deadline: "2026-10-10T02:00:00.000Z" })],
    };
    const merged = mergeCalendarItems(current, { from: "2026-09-30T22:00:00.000Z", to: "2026-10-09T22:00:00.000Z", items: [] }, berlin);
    expect(merged.items).toEqual([]);
  });

  test("counts what the days in view show, with each night on the day before it", () => {
    const items = [
      item("standup", { startsAt: "2026-10-09T07:15:00.000Z", endsAt: "2026-10-09T07:30:00.000Z" }),
      // 05:00 on Saturday still belongs to Friday's night.
      item("night-deadline", { deadline: "2026-10-10T03:00:00.000Z" }),
      item("saturday", { deadline: "2026-10-10T08:00:00.000Z" }),
      // A deadline without a time on Saturday, stored at its midnight.
      item("due-saturday", { deadline: "2026-10-09T22:00:00.000Z", allDay: true }),
      // All day from Thursday to Saturday.
      item("fair", { startsAt: "2026-10-07T22:00:00.000Z", endsAt: "2026-10-10T22:00:00.000Z", allDay: true }),
      item("next-week", { startsAt: "2026-10-12T08:00:00.000Z", endsAt: "2026-10-12T09:00:00.000Z" }),
    ];
    expect(countCalendarDays(items, "2026-10-09", "2026-10-09", berlin)).toBe(3);
    expect(countCalendarDays(items, "2026-10-10", "2026-10-10", berlin)).toBe(3);
    expect(countCalendarDays(items, "2026-10-05", "2026-10-11", berlin)).toBe(5);
  });
});

describe("Spaces month blocks", () => {
  test("month loads sixteen whole weeks around the first, across the Berlin clock change", () => {
    expect(calendarWindow("month", new Date("2026-10-08T22:00:00Z"), berlin)).toEqual({
      from: "2026-08-23T22:00:00.000Z",
      to: "2026-12-13T23:00:00.000Z",
    });
    expect(calendarWindow("month", new Date("2026-10-09T12:00:00Z"), { ...berlin, firstDayOfWeek: 0 })).toEqual({
      from: "2026-08-22T22:00:00.000Z",
      to: "2026-12-12T23:00:00.000Z",
    });
  });
  test("loads eight weeks instead of the timed views' one, and keeps the maximum range", () => {
    expect(calendarBlockDays("month")).toBe(56);
    expect(calendarBlockDays("day")).toBe(7);
    expect(calendarBlockDays("week")).toBe(7);
    const range = calendarWindow("month", new Date("2026-10-09T12:00:00Z"), berlin);
    expect(calendarBlock(range, "earlier", 56, berlin)).toEqual({ from: "2026-06-28T22:00:00.000Z", to: range.from });
    expect(calendarBlock(range, "later", 56, berlin)).toEqual({ from: range.to, to: "2027-02-07T23:00:00.000Z" });
    // eleven months and eight weeks more: the first eight weeks go
    const year = { from: "2025-12-28T23:00:00.000Z", to: "2026-11-29T23:00:00.000Z", items: [] };
    const held = holdCalendarDays(
      mergeCalendarItems(year, { ...calendarBlock(year, "later", 56, berlin), items: [] }, berlin),
      "later",
      56,
      berlin,
    );
    expect({ from: held.from, to: held.to }).toEqual({ from: "2026-02-22T23:00:00.000Z", to: "2027-01-24T23:00:00.000Z" });
  });
  // October 25, 2026, is the day the clocks go back in Berlin; the week of December 28 crosses New Year.
  test.each(["2weeks", "3weeks", "4weeks"] as const)("%s loads five weeks before the week of its date and eleven from it on", (view) => {
    expect(calendarWindow(view, new Date("2026-10-08T22:00:00Z"), berlin)).toEqual({
      from: "2026-08-30T22:00:00.000Z",
      to: "2026-12-20T23:00:00.000Z",
    });
    // Sunday, October 25, belongs to the week of Monday the 19th.
    expect(calendarWindow(view, new Date("2026-10-24T22:00:00Z"), berlin)).toEqual({
      from: "2026-09-13T22:00:00.000Z",
      to: "2027-01-03T23:00:00.000Z",
    });
    // Friday, January 1, 2027, belongs to the week of December 28.
    expect(calendarWindow(view, new Date("2026-12-31T23:00:00Z"), berlin)).toEqual({
      from: "2026-11-22T23:00:00.000Z",
      to: "2027-03-14T23:00:00.000Z",
    });
  });

  test("the list loads eight weeks from its date on, never a day before it", () => {
    expect(calendarWindow("list", new Date("2026-10-24T22:00:00Z"), berlin)).toEqual({
      from: "2026-10-24T22:00:00.000Z",
      to: "2026-12-19T23:00:00.000Z",
    });
    expect(calendarWindow("list", new Date("2026-12-30T23:00:00Z"), berlin)).toEqual({
      from: "2026-12-30T23:00:00.000Z",
      to: "2027-02-24T23:00:00.000Z",
    });
  });

  test.each(["2weeks", "3weeks", "4weeks", "list"] as const)("%s adds whole blocks of eight weeks and holds at most a year", (view) => {
    expect(isBlockLoadingCalendarView(view)).toBe(true);
    // The hours of a day belong to the day and the week alone.
    expect(isScrollingCalendarView(view)).toBe(false);
    const days = calendarBlockDays(view);
    expect(days).toBe(56);
    let held = { ...calendarWindow(view, new Date("2026-10-24T22:00:00Z"), berlin), items: [] as CalendarItem[] };
    for (let step = 0; step < 8; step++) {
      const block = calendarBlock(held, "later", days, berlin);
      expect(block.from).toBe(held.to);
      held = holdCalendarDays(mergeCalendarItems(held, { ...block, items: [] }, berlin), "later", days, berlin);
      expect((Date.parse(held.to) - Date.parse(held.from)) / 86_400_000).toBeLessThanOrEqual(CALENDAR_MAX_DAYS);
    }
  });

  test("month uses block loading without acquiring timed-day deadline or count policy", () => {
    expect(isBlockLoadingCalendarView("month")).toBe(true);
    expect(isScrollingCalendarView("month")).toBe(false);
    expect(isBlockLoadingCalendarView("year")).toBe(false);
  });
});

test.each(["America/Los_Angeles", "Europe/Berlin", "Pacific/Kiritimati"])(
  "counts and merges all-day deadlines by their date in %s",
  (timeZone) => {
    const context = { timeZone };
    const task = item("Due001", { deadline: "2026-10-24", deadlineAllDay: true });
    expect(countCalendarDays([task], "2026-10-24", "2026-10-24", context)).toBe(1);
    expect(countCalendarDays([task], "2026-10-23", "2026-10-23", context)).toBe(0);
    expect(countCalendarDays([task], "2026-10-25", "2026-10-25", context)).toBe(0);
    const range = {
      from: dates.zonedDateTimeToInstant("2026-10-24T00:00", timeZone),
      to: dates.zonedDateTimeToInstant("2026-10-25T00:00", timeZone),
    };
    expect(mergeCalendarItems({ ...range, items: [task] }, { ...range, items: [] }, context).items).toEqual([]);
  },
);
