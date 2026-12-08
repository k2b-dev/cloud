import { expect, test } from "bun:test";
import type { OverviewWork } from "../overview-contracts";
import { toWorkPage } from "./overview-rows";

const item = (overrides: Partial<OverviewWork["items"][number]> = {}): OverviewWork["items"][number] => ({
  shortId: "Item01",
  spaceShortId: "Space1",
  spaceName: "Launch",
  spaceColor: "#3b82f6",
  title: "Ship overview",
  priority: null,
  startsAt: null,
  endsAt: null,
  deadline: null,
  deadlineAllDay: false,
  canWrite: true,
  ...overrides,
});
const page = (items: OverviewWork["items"]): OverviewWork => ({
  view: "mine",
  items,
  nextOffset: null,
  counts: { mine: items.length, today: 0, upcoming: 0 },
});

// My work's props are what the browser parses before it hydrates: a row carries what it shows, and nothing it does not.
test("a row carries only what it shows; what it leaves out is its default", () => {
  const work = toWorkPage(page([item(), item({ shortId: "Item02", priority: "low", deadline: "2026-11-30", deadlineAllDay: true })]));
  expect(work.rows).toEqual([
    { id: "Item01", space: "Space1", title: "Ship overview" },
    { id: "Item02", space: "Space1", title: "Ship overview", due: "2026-11-30", allDay: true },
  ]);
  // each Space's name and colour (its mark) once for the page, not on every row; no colour where it has none
  expect(work.spaces).toEqual({ Space1: { name: "Launch", color: "#3b82f6" } });
  expect(toWorkPage(page([item({ spaceColor: null })])).spaces).toEqual({ Space1: { name: "Launch" } });
  expect(JSON.stringify(work.rows)).not.toMatch(/spaceColor|color|canWrite|priority|null/);
  // an event's place and an item's first tags, where it has them (mockup v6 "until 10:00 · Room 2", "Planned · offsite")
  expect(toWorkPage(page([item({ place: "Room 2", tagNames: ["offsite"] })])).rows[0]).toEqual({
    id: "Item01",
    space: "Space1",
    title: "Ship overview",
    place: "Room 2",
    tags: ["offsite"],
  });
  expect(toWorkPage(page([item({ tagNames: [] })])).rows[0]).toEqual({ id: "Item01", space: "Space1", title: "Ship overview" });
});

test("the people on a row are the faces its stack shows, named, with a picture only where there is one, and +n", () => {
  const person = (n: number, avatarHash: string | null = null) => ({
    id: `0000000${n}-0000-4000-8000-000000000000`,
    name: `Person ${n}`,
    avatarHash,
  });
  const [row] = toWorkPage(
    page([item({ status: "In progress", priority: "urgent", assigned: [person(1, "abc"), person(2), person(3)], assignedCount: 5 })]),
  ).rows;
  expect(row).toEqual({
    id: "Item01",
    space: "Space1",
    title: "Ship overview",
    status: "In progress",
    urgency: "urgent",
    people: [
      { name: "Person 1", image: "/api/accounts/users/00000001-0000-4000-8000-000000000000/avatar?rev=abc" },
      { name: "Person 2" },
      { name: "Person 3" },
    ],
    more: 2,
  });
  // a task the reader may not change says so, so its tick stays closed; an event has no tick and needs no word
  expect(toWorkPage(page([item({ canWrite: false })])).rows[0]?.readOnly).toBe(true);
  expect(
    toWorkPage(page([item({ canWrite: false, startsAt: "2026-11-30T09:00:00.000Z", endsAt: "2026-11-30T10:00:00.000Z" })])).rows[0]
      ?.readOnly,
  ).toBeUndefined();
  // no person's id but where their picture needs it
  expect(JSON.stringify(row).match(/0000000\d-/g)).toEqual(["00000001-"]);
});
