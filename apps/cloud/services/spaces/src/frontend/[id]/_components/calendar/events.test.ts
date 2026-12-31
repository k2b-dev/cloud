import { describe, expect, test } from "bun:test";
import type { CalendarItem } from "@/contracts";
import { eventsOf, openedItem } from "./events";
import { defaultCalendarFilter } from "./filter";

const item = (fields: Partial<CalendarItem>): CalendarItem => ({
  id: "Item01",
  spaceId: "Space1",
  spaceName: "Planning",
  spaceColor: "#6366f1",
  title: "Kickoff",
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
  columnId: "Colum1",
  assignees: [],
  activeBlockerCount: 0,
  ...fields,
});
const look = {
  idOf: (one: CalendarItem) => one.id,
  spaceHref: "/app/spaces/Space1",
  filter: { ...defaultCalendarFilter, type: "task" as const },
  columns: [],
  canWrite: true,
  dateConfig: { timeZone: "Europe/Berlin", locale: "en" },
  words: { urgent: "Urgent", high: "High" },
};
const span = { startsAt: "2026-10-25T08:00:00.000Z", endsAt: "2026-10-25T09:00:00.000Z" };

describe("a Space's items as events of the calendar", () => {
  test("a deadline is a task that takes no time; without a clock time it is due that day", () => {
    const toEvent = eventsOf(look);
    expect(toEvent(item({ deadline: "2026-10-25T10:00:00.000Z" }))).toMatchObject({
      kind: "task",
      start: "2026-10-25T10:00:00.000Z",
      allDay: false,
      done: false,
      can: { move: true, resize: false, check: true },
    });
    const day = toEvent(item({ deadline: "2026-10-25", deadlineAllDay: true }));
    // midnight in Berlin, on the day the clocks go back
    expect(day).toMatchObject({ kind: "task", start: "2026-10-24T22:00:00.000Z", allDay: true });
    expect(day.end).toBeUndefined();
  });

  test("a task planned into a time slot is an event with a ring", () => {
    expect(eventsOf(look)(item({ ...span, deadline: "2026-10-30" }))).toMatchObject({
      kind: "event",
      done: false,
      can: { resize: true, check: true },
    });
    expect(eventsOf(look)(item(span)).done).toBeUndefined();
  });

  test("a blocked or repeating task shows its ring but cannot be checked off here", () => {
    expect(eventsOf(look)(item({ deadline: "2026-10-30", activeBlockerCount: 1 }))).toMatchObject({ done: false, can: { check: false } });
    expect(
      eventsOf(look)(item({ ...span, recurrenceId: span.startsAt, recurringEventId: "Serie1", isRecurringInstance: true })),
    ).toMatchObject({ repeats: true, can: { check: false } });
  });

  test("a reader without write access can change nothing", () => {
    expect(eventsOf({ ...look, canWrite: false })(item({ deadline: "2026-10-30" })).can).toEqual({
      move: false,
      resize: false,
      check: false,
    });
  });

  test("its page is its own day with the filter, whatever the calendar shows, and one occurrence opens its series", () => {
    const occurrence = item({
      ...span,
      id: `Serie1:${span.startsAt}`,
      recurrenceId: span.startsAt,
      recurringEventId: "Serie1",
      isRecurringInstance: true,
    });
    const url = new URL(eventsOf(look)(occurrence).href!, "https://cloud.test");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      view: "calendar",
      cd: "2026-10-25",
      ctype: "task",
      item: "Serie1",
      occurrence: span.startsAt,
    });
    // an event of the series that was changed on its own has an item of its own
    expect(openedItem({ ...occurrence, id: "Other1", isRecurringInstance: false })).toEqual({
      itemId: "Other1",
      occurrenceId: span.startsAt,
    });
  });

  test("an item that did not change keeps its event", () => {
    const toEvent = eventsOf(look);
    const same = item(span);
    expect(toEvent(same)).toBe(toEvent(same));
    expect(toEvent({ ...same })).not.toBe(toEvent(same));
  });
});
