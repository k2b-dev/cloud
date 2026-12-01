import { describe, expect, test } from "bun:test";
import type { SpaceItem } from "@/contracts";
import { boardFilter, defaultFilter } from "../filter/types";
import { boardVirtualKinds, kanbanBucketFilter, urgencyOrder } from "./bucket-filter";

const filter = boardFilter({ ...defaultFilter, assignedTo: "me", deadlineFilter: "week" });
const request = (bucket: Parameters<typeof kanbanBucketFilter>[0]["bucket"], kinds: ("blocked" | "overdue")[]) =>
  kanbanBucketFilter({ bucket, virtualKinds: new Set(kinds), filter, page: 2, pageSize: 30 });
const open = { kind: "column" as const, columnId: "Col001", isDone: false };
const done = { kind: "column" as const, columnId: "Col004", isDone: true };

describe("Kanban bucket requests", () => {
  test("without automatic columns a status column holds all its items", () => {
    const body = request(open, []);
    expect(body).toMatchObject({ status: "active", columnIds: ["Col001"], assignedTo: "me", deadlineFilter: "week", page: 2 });
    expect(body.blocked).toBeUndefined();
    expect(body.overdue).toBeUndefined();
  });

  test("an open status column leaves the tasks of enabled automatic columns to them", () => {
    expect(request(open, ["blocked"])).toMatchObject({ blocked: false, columnIds: ["Col001"] });
    expect(request(open, ["overdue"])).toMatchObject({ overdue: false });
    expect(request(open, ["blocked", "overdue"])).toMatchObject({ blocked: false, overdue: false });
  });

  test("a done column keeps every completed item", () => {
    const body = request(done, ["blocked", "overdue"]);
    expect(body).toMatchObject({ status: "completed", columnIds: ["Col004"] });
    expect(body.blocked).toBeUndefined();
    expect(body.overdue).toBeUndefined();
  });

  test("Blocked gathers open blocked tasks of every status; Overdue leaves them to Blocked", () => {
    const blocked = request({ kind: "blocked", columnId: null, isDone: false }, ["blocked", "overdue"]);
    expect(blocked).toMatchObject({ status: "active", blocked: true, assignedTo: "me" });
    expect(blocked.columnIds).toBeUndefined();
    expect(blocked.overdue).toBeUndefined();

    expect(request({ kind: "overdue", columnId: null, isDone: false }, ["blocked", "overdue"])).toMatchObject({
      status: "active",
      overdue: true,
      blocked: false,
    });
    expect(request({ kind: "overdue", columnId: null, isDone: false }, ["overdue"]).blocked).toBeUndefined();
  });

  // Design QA (W3, 01.12.): urgency is the question Overdue answers, so it lists Urgent first, then by due date.
  test("Overdue orders its tasks by urgency, then by due date; a status column keeps the board's order", () => {
    expect(request({ kind: "overdue", columnId: null, isDone: false }, ["overdue"])).toMatchObject({ sort: "urgency", sortDesc: false });
    expect(request(open, ["overdue"])).toMatchObject({ sort: "column" });
    expect(request({ kind: "blocked", columnId: null, isDone: false }, ["blocked"])).toMatchObject({ sort: "column" });
  });

  test("the board's automatic columns come from its buckets", () => {
    expect([...boardVirtualKinds([{ kind: "column" }, { kind: "overdue" }])]).toEqual(["overdue"]);
  });
});

describe("Overdue's order on the board", () => {
  const task = (id: string, priority: SpaceItem["priority"], deadline: string | null, rank = "1024"): SpaceItem => ({
    id,
    spaceId: "Space1",
    columnId: "Col001",
    title: id,
    description: null,
    location: null,
    url: null,
    startsAt: null,
    endsAt: null,
    allDay: false,
    deadline,
    deadlineAllDay: false,
    estimatedDurationMinutes: null,
    activeBlockerCount: 0,
    priority,
    recurrence: null,
    recurringEventId: null,
    recurrenceId: null,
    rank,
    completedAt: null,
    createdBy: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    assignees: [],
    tags: [],
  });
  test("the most urgent first, then the earliest due (a due day from its start in the viewer's zone), then the manual order", () => {
    const tasks = [
      task("none", null, "2026-01-01T00:00:00Z"),
      task("low-late", "low", "2026-03-01T00:00:00Z"),
      task("high-day", "high", "2026-02-02"),
      task("high-time", "high", "2026-02-02T08:00:00Z"),
      task("low-undated", "low", null),
      task("urgent", "urgent", "2026-04-01T00:00:00Z"),
      task("low-early-b", "low", "2026-01-05T00:00:00Z", "2048"),
      task("low-early-a", "low", "2026-01-05T00:00:00Z", "1024"),
    ];
    expect(tasks.sort(urgencyOrder({ timeZone: "Europe/Berlin", locale: "en" })).map((entry) => entry.id)).toEqual([
      "urgent",
      // 2026-02-02 starts at 00:00 in Berlin (23:00 UTC the day before), before 08:00 UTC that day
      "high-day",
      "high-time",
      "low-early-a",
      "low-early-b",
      "low-late",
      "low-undated",
      "none",
    ]);
  });
});
