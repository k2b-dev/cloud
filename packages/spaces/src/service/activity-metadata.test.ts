import { expect, test } from "bun:test";
import { assigneeChange, changeFacts, hasChanges, itemChangeMetadata, listDifference, tagChange } from "./activity-metadata";

const before: Parameters<typeof itemChangeMetadata>[0] = {
  title: "Before",
  description: "Old private content",
  location: null,
  url: null,
  startsAt: null,
  endsAt: null,
  allDay: false,
  deadline: null,
  estimatedDurationMinutes: null,
  priority: null,
  recurrence: null,
  recurringEventId: null,
  recurrenceId: null,
};
test("records the values before and after, and of a description only that it changed", () => {
  const metadata = itemChangeMetadata(before, {
    ...before,
    title: "New title",
    description: "New private content",
    url: "https://private.example",
    deadline: "2026-10-23",
    priority: "high",
    estimatedDurationMinutes: 30,
  });
  expect(metadata).toEqual({
    changed: ["description", "url"],
    changes: {
      title: { from: "Before", to: "New title" },
      deadline: { from: null, to: "2026-10-23" },
      priority: { from: null, to: "high" },
      estimate: { from: null, to: 30 },
    },
  });
  expect(JSON.stringify(metadata)).not.toContain("private");
});
test("the same values are no change, in whatever order a list comes", () => {
  const [a, b] = [
    { id: "a", name: "A" },
    { id: "b", name: "B" },
  ];
  const same = itemChangeMetadata(before, before, {
    tags: tagChange([a!, b!], [b!, a!]),
    assignees: assigneeChange([{ id: "x" }, { id: "y" }], [{ id: "y" }, { id: "x" }]),
  });
  expect(same).toEqual({ changed: [], changes: {} });
  expect(hasChanges(same)).toBeFalse();
  expect(hasChanges(itemChangeMetadata(before, before, { tags: tagChange([a!], []) }))).toBeTrue();
});
test("one instant in another spelling is no change", () => {
  const event = {
    ...before,
    startsAt: "2026-10-24T08:00:00.000Z",
    endsAt: "2026-10-24T09:00:00.000Z",
    deadline: "2026-10-23T10:00:00.000Z",
  };
  const same = { ...event, startsAt: "2026-10-24T08:00:00Z", endsAt: "2026-10-24T11:00:00+02:00", deadline: "2026-10-23T10:00:00Z" };
  expect(itemChangeMetadata(event, same)).toEqual({ changed: [], changes: {} });
  expect(itemChangeMetadata(event, { ...same, deadline: "2026-10-23" }).changes).toEqual({
    deadline: { from: "2026-10-23T10:00:00.000Z", to: "2026-10-23" },
  });
});
test("an event's start and end are one value, and its facts name the fields that moved", () => {
  const event = { ...before, startsAt: "2026-10-24T08:00:00.000Z", endsAt: "2026-10-24T09:00:00.000Z" };
  const { changes } = itemChangeMetadata(event, { ...event, endsAt: "2026-10-24T10:00:00.000Z" });
  expect(changes).toEqual({
    schedule: {
      from: { startsAt: event.startsAt, endsAt: event.endsAt, allDay: false },
      to: { startsAt: event.startsAt, endsAt: "2026-10-24T10:00:00.000Z", allDay: false },
    },
  });
  expect(changeFacts(changes)).toEqual({
    changed: ["endsAt"],
    startsAt: event.startsAt,
    endsAt: "2026-10-24T10:00:00.000Z",
    allDay: false,
  });
  expect(itemChangeMetadata(event, before).changes.schedule?.to).toBeNull();
});
test("names what a list gained and lost", () => {
  expect(
    listDifference(assigneeChange([{ id: "retained" }, { id: "removed" }], [{ id: "added" }, { id: "retained" }]), (id) => id),
  ).toEqual({
    added: ["added"],
    removed: ["removed"],
  });
});
