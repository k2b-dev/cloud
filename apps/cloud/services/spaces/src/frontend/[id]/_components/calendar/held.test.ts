import { describe, expect, test } from "bun:test";
import type { CalendarItem } from "@/contracts";
import { createHeld, movedAlong, movedWith } from "./held";

const BERLIN = { timeZone: "Europe/Berlin", locale: "en" };
const item = (fields: Partial<CalendarItem>): CalendarItem => ({
  id: "Item01",
  spaceId: "Space1",
  spaceName: "Planning",
  spaceColor: "#6366f1",
  title: "Kickoff",
  descriptionPreview: null,
  location: null,
  url: null,
  startsAt: "2026-10-12T07:00:00.000Z",
  endsAt: "2026-10-12T08:00:00.000Z",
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
const RULE = { rrule: "FREQ=DAILY;COUNT=5", dtstart: "2026-10-12T07:00:00.000Z" };
/** An event as the series has it. */
const event = (day: number, recurrence = RULE) => {
  const recurrenceId = `2026-10-${day}T07:00:00.000Z`;
  return item({
    id: `Series:${recurrenceId}`,
    startsAt: recurrenceId,
    endsAt: `2026-10-${day}T08:00:00.000Z`,
    recurringEventId: "Series",
    recurrenceId,
    recurrence: { ...recurrence, exdate: [] },
    isRecurringInstance: true,
  });
};
/** An event of the series that was changed on its own. */
const changed = item({
  id: "Own",
  startsAt: "2026-10-13T10:00:00.000Z",
  recurringEventId: "Series",
  recurrenceId: "2026-10-13T07:00:00.000Z",
});

describe("times that move along", () => {
  test("a week stays a week on the clock, also over a change of it", () => {
    const from = "2026-10-19T07:00:00.000Z"; // 9:00 in summer time
    const to = new Date("2026-10-26T08:00:00.000Z"); // 9:00 in winter time
    expect(movedAlong("2026-10-19T08:30:00.000Z", from, to, BERLIN)).toBe("2026-10-26T09:30:00.000Z");
    expect(movedAlong("2026-11-02T08:00:00.000Z", from, to, BERLIN)).toBe("2026-11-09T08:00:00.000Z");
  });

  test("an event changed on its own goes as far as its series, with its date", () => {
    const now = {
      itemId: "Own",
      seriesId: "Series",
      recurrenceId: changed.recurrenceId,
      startsAt: changed.startsAt,
      endsAt: null,
      follows: false,
    };
    expect(movedWith(now, "2026-10-12T07:00:00.000Z", new Date("2026-10-13T08:00:00.000Z"), BERLIN)).toEqual({
      ...now,
      recurrenceId: "2026-10-14T08:00:00.000Z",
      startsAt: "2026-10-14T11:00:00.000Z",
    });
  });
});

describe("what the person saw when they took hold of an entry", () => {
  const OTHER = { rrule: "FREQ=WEEKLY", dtstart: "2026-10-12T07:00:00.000Z" };

  test("a repetition that was read later is never sent as the one they saw", () => {
    let items = [event(12), event(13)];
    const held = createHeld(() => items);
    held.take();
    items = [event(12, OTHER), event(13, OTHER)];
    const entry = held.find(event(13).id)!;
    expect(held.repeats(entry, "Series")).toEqual(RULE);
    held.take();
    expect(held.repeats(held.find(event(13).id)!, "Series")).toEqual(OTHER);
  });

  test("a single event repeats as null, and a series that is not in view is not known", () => {
    const held = createHeld(() => [item({}), changed]);
    expect(held.repeats(held.find("Item01")!, "Item01")).toBeNull();
    expect(held.repeats(held.find("Own")!, "Series")).toBeUndefined();
    expect(createHeld(() => [changed, event(14)]).find("Own")!.repeats).toEqual(RULE);
    expect(held.find("Gone")).toBeUndefined();
  });

  test("their own save counts at once, for what they held before it and until the calendar has read it", () => {
    let items = [event(12), event(13)];
    const held = createHeld(() => items);
    held.take();
    const first = held.find(event(13).id)!;
    const later = { rrule: RULE.rrule, dtstart: "2026-10-12T08:00:00.000Z" };
    held.saved(new Map([["Series", later]]), (entry) =>
      movedWith(entry, "2026-10-12T07:00:00.000Z", new Date("2026-10-12T08:00:00.000Z"), BERLIN),
    );
    // Taken again while the calendar still holds the old entries.
    held.take();
    for (const entry of [first, held.find(event(13).id)!]) {
      expect(held.repeats(entry, "Series")).toEqual(later);
      expect(held.current(entry).recurrenceId).toBe("2026-10-13T08:00:00.000Z");
    }
    // The calendar has read again: what someone else changed since counts now.
    items = [event(12, OTHER), event(13, OTHER)];
    held.take();
    const read = held.find(event(13).id)!;
    expect(held.repeats(read, "Series")).toEqual(OTHER);
    expect(held.current(read).recurrenceId).toBe("2026-10-13T07:00:00.000Z");
  });
});

describe("the ids of the events of a series in the calendar", () => {
  test("a series that this person moved gets new ids once it is read, because its old dates come back with the old times", () => {
    let items = [event(12), event(13), changed, item({})];
    const held = createHeld(() => items);
    const before = items.map(held.idOf);
    expect(before).toEqual(items.map(({ id }) => id));
    held.take();
    const dragged = held.find(before[1]!)!;
    held.saved(new Map(), (entry) => entry, "Series");
    // What shows keeps its id until the calendar has read again, so the moved event stays where it was dropped.
    expect(items.map(held.idOf)).toEqual(before);
    expect(held.find(before[1]!)!.item).toBe(dragged.item);
    items = [event(13), event(14), { ...changed }, item({})];
    const after = items.map(held.idOf);
    expect(after.slice(0, 2).filter((id) => before.includes(id))).toEqual([]);
    expect(after.slice(2)).toEqual(before.slice(2));
    held.take();
    expect(held.find(after[0]!)!.item).toBe(items[0]!);
  });

  test("a change that moves no series leaves every id, so the focus stays on its event", () => {
    let items = [event(12), event(13)];
    const held = createHeld(() => items);
    const before = items.map(held.idOf);
    held.saved(new Map());
    items = [event(12), event(13)];
    expect(items.map(held.idOf)).toEqual(before);
  });
});
