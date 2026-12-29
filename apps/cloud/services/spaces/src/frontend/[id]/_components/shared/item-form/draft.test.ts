import { expect, test } from "bun:test";
import { createRoot } from "solid-js";
import { createItemDraft } from "./draft";
import type { ItemFormProps } from "./types";

const series: NonNullable<ItemFormProps["item"]> = {
  id: "Item01",
  spaceId: "Space1",
  columnId: "Col001",
  title: "Standup",
  description: null,
  location: null,
  url: null,
  startsAt: "2027-03-02T09:00:00.000Z",
  endsAt: "2027-03-02T09:30:00.000Z",
  allDay: false,
  deadline: null,
  deadlineAllDay: false,
  estimatedDurationMinutes: null,
  activeBlockerCount: 0,
  priority: null,
  recurrence: { rrule: "FREQ=WEEKLY", dtstart: "2027-03-02T09:00:00.000Z", exdate: [] },
  recurringEventId: null,
  recurrenceId: null,
  rank: "1024",
  completedAt: null,
  createdBy: "11111111-1111-4111-8111-111111111111",
  createdAt: "2027-03-01T08:00:00Z",
  updatedAt: "2027-03-01T08:00:00Z",
};

const open = (item: typeof series, timeZone = "Europe/Berlin") =>
  createItemDraft(
    {
      space: { id: "Space1", name: "Team", color: "#2563eb" },
      item,
      columns: [],
      tags: [],
      onSubmit: () => {},
      onCancel: () => {},
    },
    { timeZone, locale: "en" },
  );

test("removing the repetition sends no time nobody changed", () => {
  createRoot((dispose) => {
    const draft = open(series);
    draft.setRepeat("choice", "never");
    expect(draft.changes()).toEqual({
      recurrence: null,
      expectedRecurrence: { rrule: "FREQ=WEEKLY", dtstart: "2027-03-02T09:00:00.000Z" },
    });
    dispose();
  });
});

test("a loaded event takes the place of the time and the repetition, and what the person typed elsewhere stays", () => {
  for (const timeZone of ["Europe/Berlin", "America/Los_Angeles", "Pacific/Auckland"])
    createRoot((dispose) => {
      const draft = open(series, timeZone);
      draft.setFields({ place: "Hall 1", title: "My title" });
      draft.setRepeat({ choice: "daily", ends: "after", count: "3" });
      draft.time.setMinutes(90);
      draft.load({
        ...series,
        title: "Kick-off",
        description: "Agenda",
        url: "https://example.com/plan",
        priority: "high",
        startsAt: "2027-03-04T13:00:00.000Z",
        endsAt: "2027-03-04T14:00:00.000Z",
        recurrence: null,
      });
      expect(draft.fields).toMatchObject({
        title: "My title",
        place: "Hall 1",
        description: "Agenda",
        link: "https://example.com/plan",
        priority: "high",
      });
      expect(draft.repeat.choice).toBe("never");
      expect(draft.changes()).toEqual({ title: "My title", location: "Hall 1" });

      // What the person sets now counts from the event that the form shows.
      draft.setRepeat({ choice: "weekly", ends: "after", count: "2" });
      expect(draft.changes()).toMatchObject({
        startsAt: "2027-03-04T13:00:00.000Z",
        endsAt: "2027-03-04T14:00:00.000Z",
        recurrence: { rrule: "FREQ=WEEKLY;COUNT=2", dtstart: "2027-03-04T13:00:00.000Z" },
        expectedRecurrence: null,
      });
      dispose();
    });
});

test("a loaded event with whole days keeps no hours from before, and a second one replaces the first", () => {
  createRoot((dispose) => {
    const draft = open(series);
    const days = { startsAt: "2027-03-03T23:00:00.000Z", endsAt: "2027-03-05T23:00:00.000Z", allDay: true };
    draft.load({ ...series, ...days, recurrence: { rrule: "FREQ=MONTHLY", dtstart: days.startsAt, exdate: [] } });
    expect([draft.time.firstDay(), draft.time.lastDay(), draft.time.allDay()]).toEqual(["2027-03-04", "2027-03-05", true]);
    expect(draft.repeat.choice).toBe("monthly");
    expect(draft.changes()).toEqual({});
    draft.time.setFirstDay("2027-03-10");
    expect(draft.time.changed()).toBe(true);
    draft.load(series);
    expect(draft.time.start()).toBe("2027-03-02T10:00");
    expect(draft.repeat.choice).toBe("weekly");
    expect(draft.changes()).toEqual({});
    dispose();
  });
});
