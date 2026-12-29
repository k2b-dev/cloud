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

test("removing the repetition sends no time nobody changed", () => {
  createRoot((dispose) => {
    const draft = createItemDraft(
      {
        space: { id: "Space1", name: "Team", color: "#2563eb" },
        item: series,
        columns: [],
        tags: [],
        onSubmit: () => {},
        onCancel: () => {},
      },
      { timeZone: "Europe/Berlin", locale: "en" },
    );
    draft.setRepeat("choice", "never");
    expect(draft.changes()).toEqual({
      recurrence: null,
      expectedRecurrence: { rrule: "FREQ=WEEKLY", dtstart: "2027-03-02T09:00:00.000Z" },
    });
    dispose();
  });
});
