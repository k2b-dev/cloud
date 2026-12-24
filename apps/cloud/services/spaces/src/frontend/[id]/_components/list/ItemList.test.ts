import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { dates } from "@k2b/stdlib";
import type { SpaceItem } from "@/contracts";
import { getEffectiveSchedule, groupItems } from "./item-list-groups";

const SPACE_ID = "Space1";
const COLUMN_ID = "Col001";
let nextItemId = 0;

const item = (overrides: Partial<SpaceItem> = {}): SpaceItem => ({
  id: `It${String(++nextItemId).padStart(4, "0")}`,
  spaceId: SPACE_ID,
  columnId: COLUMN_ID,
  title: "Item",
  description: null,
  location: null,
  url: null,
  startsAt: null,
  endsAt: null,
  allDay: false,
  deadline: null,
  deadlineAllDay: false,
  estimatedDurationMinutes: null,
  activeBlockerCount: 0,
  priority: null,
  recurrence: null,
  recurringEventId: null,
  recurrenceId: null,
  rank: "1024",
  completedAt: null,
  createdBy: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

describe("Spaces overview schedule", () => {
  test("uses event starts and task deadlines as the effective schedule", () => {
    const event = item({
      startsAt: "2026-02-10T09:00:00.000Z",
      endsAt: "2026-02-10T10:00:00.000Z",
      deadline: "2026-02-12T00:00:00.000Z",
    });
    const task = item({ deadline: "2026-02-11T12:00:00.000Z" });

    expect(getEffectiveSchedule(event)).toBe(event.startsAt);
    expect(getEffectiveSchedule(task)).toBe(task.deadline);
  });

  test("separates overdue tasks, past events, exact dates, and unscheduled items", () => {
    const dateConfig = { timeZone: "UTC", locale: "en" };
    const today = dates.today(dateConfig);
    const yesterday = dates.addDays(today, -1, dateConfig).toISOString();
    const tomorrow = dates.addDays(today, 1, dateConfig).toISOString();
    const grouped = groupItems(
      [
        item({ title: "Overdue", deadline: yesterday }),
        item({ title: "Past event", startsAt: yesterday, endsAt: yesterday }),
        item({ title: "Today", deadline: today.toISOString() }),
        item({ title: "Tomorrow", startsAt: tomorrow, endsAt: tomorrow }),
        item({ title: "No date" }),
      ],
      "deadline",
      [],
      [],
      dateConfig,
    );

    expect(grouped.groups.map((group) => group.key)).toEqual([
      "overdue",
      "past-events",
      `date:${dates.formatDateKey(today, dateConfig)}`,
      `date:${dates.formatDateKey(tomorrow, dateConfig)}`,
      "none",
    ]);
    expect(grouped.groups.map((group) => group.label)).toEqual(["Overdue", "Past events", "Today", "Tomorrow", "No date"]);
  });
});

// Approved mockup v6 (frame "list"): "Today" with "Mon, Nov 30" after its count, "Tomorrow" with "Tue, Dec 1", "Wednesday"
// with "Dec 2"; the days after the next seven stand in "Later", which names no one date. Monday 30 November 2026 in UTC.
describe("schedule group heads", () => {
  afterEach(() => setSystemTime());
  test("an event that began yesterday stands under today while it runs, and is past once its last day is over", () => {
    const dateConfig = { timeZone: "Europe/Berlin", locale: "en" };
    const night = item({ title: "Night", startsAt: "2026-12-22T21:00:00Z", endsAt: "2026-12-23T08:00:00Z" });
    const fair = item({ title: "Fair", startsAt: "2026-12-21T23:00:00Z", endsAt: "2026-12-23T23:00:00Z", allDay: true });
    // over at midnight: it never reached the 23rd
    const evening = item({ title: "Evening", startsAt: "2026-12-22T18:00:00Z", endsAt: "2026-12-22T23:00:00Z" });
    const titlesAt = (now: string) => {
      setSystemTime(new Date(now));
      const { groups, itemsByGroup } = groupItems([night, fair, evening], "deadline", [], [], dateConfig);
      return groups.map((group) => [group.label, itemsByGroup[group.key]!.map((entry) => entry.title)]);
    };
    expect(titlesAt("2026-12-23T02:30:00Z")).toEqual([
      ["Past events", ["Evening"]],
      ["Today", ["Night", "Fair"]],
    ]);
    expect(titlesAt("2026-12-24T02:30:00Z")).toEqual([["Past events", ["Night", "Fair", "Evening"]]]);
  });

  test("an instant and a calendar day share a single local heading across the spring clock change", () => {
    setSystemTime(new Date("2026-03-27T13:00:00Z"));
    const instant = item({ startsAt: "2026-03-29T22:15:00Z", endsAt: "2026-03-29T23:15:00Z" });
    const calendarDay = item({ deadline: "2026-03-30", deadlineAllDay: true });
    for (const pair of [
      [instant, calendarDay],
      [calendarDay, instant],
    ]) {
      const result = groupItems(pair, "deadline", [], [], { timeZone: "Europe/Berlin", locale: "en" });
      expect(result.groups).toMatchObject([{ key: "date:2026-03-30", label: "Monday", meta: "Mar 30" }]);
      expect(result.itemsByGroup["date:2026-03-30"]).toEqual(pair);
    }
  });

  test("name the day once, in the reader's locale; the days after the next seven are Later", () => {
    setSystemTime(new Date("2026-11-30T10:40:00.000Z"));
    const dateConfig = { timeZone: "UTC", locale: "en" };
    const grouped = groupItems(
      [
        item({ deadline: "2026-11-30T12:00:00.000Z" }),
        item({ deadline: "2026-12-01", deadlineAllDay: true }),
        item({ startsAt: "2026-12-02T10:00:00.000Z", endsAt: "2026-12-02T11:00:00.000Z" }),
        item({ deadline: "2027-01-04", deadlineAllDay: true }),
      ],
      "deadline",
      [],
      [],
      dateConfig,
    );
    expect(grouped.groups.map((group) => [group.label, group.meta])).toEqual([
      ["Today", "Mon, Nov 30"],
      ["Tomorrow", "Tue, Dec 1"],
      ["Wednesday", "Dec 2"],
      ["Later", undefined],
    ]);
  });
});

test("schedule groups stay chronological when priority sort puts later days first", () => {
  const dateConfig = { timeZone: "America/Los_Angeles", locale: "en" };
  const today = dates.today(dateConfig);
  const yesterday = dates.addDays(today, -1, dateConfig).toISOString();
  const firstDay = dates.addDays(today, 1, dateConfig).toISOString();
  const laterDay = dates.addDays(today, 2, dateConfig).toISOString();
  // Arrival order is priority order; ordering groups must preserve that order within each day.
  const urgentLater = item({ title: "Urgent later", deadline: laterDay, priority: "urgent" });
  const highSoon = item({ title: "High soon", deadline: firstDay, priority: "high" });
  const lowLater = item({ title: "Low later", deadline: laterDay, priority: "low" });
  const grouped = groupItems(
    [
      urgentLater,
      item({ title: "No date", priority: "urgent" }),
      highSoon,
      lowLater,
      item({ deadline: yesterday, completedAt: today.toISOString() }),
      item({ startsAt: yesterday, endsAt: yesterday }),
      item({ deadline: yesterday }),
    ],
    "deadline",
    [],
    [],
    dateConfig,
  );

  expect(grouped.groups.map((group) => group.key)).toEqual([
    "overdue",
    "past-events",
    `date:${dates.formatDateKey(yesterday, dateConfig)}`,
    `date:${dates.formatDateKey(firstDay, dateConfig)}`,
    `date:${dates.formatDateKey(laterDay, dateConfig)}`,
    "none",
  ]);
  expect(grouped.itemsByGroup[`date:${dates.formatDateKey(laterDay, dateConfig)}`]).toEqual([urgentLater, lowLater]);
});
