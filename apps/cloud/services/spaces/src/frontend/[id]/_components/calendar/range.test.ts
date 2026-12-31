import { describe, expect, test } from "bun:test";
import { dates } from "@k2b/stdlib";
import type { CalendarItem } from "@/contracts";
import { calendarItemsEnd, calendarWindow, isBlockLoadingCalendarView, mergeCalendarItems } from "./range";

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

  test("every step but the year loads its days in blocks", () => {
    for (const view of ["day", "week", "2weeks", "3weeks", "4weeks", "month", "list"] as const)
      expect(isBlockLoadingCalendarView(view)).toBe(true);
    expect(isBlockLoadingCalendarView("year")).toBe(false);
  });
});

test.each(["America/Los_Angeles", "Europe/Berlin", "Pacific/Kiritimati"])("merges all-day deadlines by their date in %s", (timeZone) => {
  const context = { timeZone };
  const task = item("Due001", { deadline: "2026-10-24", deadlineAllDay: true });
  const range = {
    from: dates.zonedDateTimeToInstant("2026-10-24T00:00", timeZone),
    to: dates.zonedDateTimeToInstant("2026-10-25T00:00", timeZone),
  };
  expect(mergeCalendarItems({ ...range, items: [task] }, { ...range, items: [] }, context).items).toEqual([]);
});
