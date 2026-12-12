import { describe, expect, test } from "bun:test";
import { groupWork, nowIndex } from "./my-work-groups";
import type { WorkRow } from "./overview-rows";

// rows as the page holds them (`toWorkPage`): what a row leaves out is its default
const item = (id: string, at: Partial<WorkRow>): WorkRow => ({ id, space: "Space1", title: id, ...at });
// Monday 30 November 2026, 10:40 in Berlin: the week ends on Sunday 6 December.
const NOW = "2026-11-30T10:40:00+01:00";
const berlin = { timeZone: "Europe/Berlin", locale: "en", firstDayOfWeek: 1 } as const;

describe("My work groups", () => {
  test("overdue, today as a timeline, the rest of the week, later; no date last", () => {
    const groups = groupWork(
      [
        item("later", { due: "2026-12-14", allDay: true }),
        item("undated", {}),
        item("sunday", { due: "2026-12-06", allDay: true }),
        item("tuesday", { due: "2026-12-01", allDay: true }),
        item("noon", { due: "2026-11-30T12:00:00+01:00" }),
        item("allday", { due: "2026-11-30", allDay: true }),
        item("meeting", { starts: "2026-11-30T09:30:00+01:00", ends: "2026-11-30T10:00:00+01:00" }),
        item("late", { due: "2026-11-26", allDay: true }),
        item("later", { due: "2026-12-14", allDay: true }),
      ],
      NOW,
      berlin,
    );
    expect(groups.map((group) => [group.key, group.entries.map((entry) => entry.item.id)])).toEqual([
      ["overdue", ["late"]],
      ["today", ["allday", "meeting", "noon"]],
      ["week", ["tuesday", "sunday"]],
      ["later", ["later", "undated"]],
    ]);
    const [overdue, today] = groups;
    expect(overdue?.entries[0]?.late).toBe(4);
    expect(today?.day).toBe("2026-11-30");
    // the meeting ended before now and goes quiet; the now line stands before noon
    expect(today?.entries.map((entry) => entry.past)).toEqual([false, true, false]);
    expect(nowIndex(today?.entries ?? [], NOW)).toBe(2);
  });

  test("today starts with whole days and keeps the tail of an overnight event", () => {
    const groups = groupWork(
      [
        item("night", { starts: "2026-11-29T22:00:00+01:00", ends: "2026-11-30T02:00:00+01:00" }),
        item("all", { starts: "2026-11-30T00:00:00+01:00", ends: "2026-12-01T00:00:00+01:00", allDay: true }),
      ],
      NOW,
      berlin,
    );
    expect(groups.map((g) => g.key)).toEqual(["today"]);
    expect(groups[0]?.entries.map((e) => [e.item.id, e.at, e.past])).toEqual([
      ["all", null, false],
      ["night", Date.parse("2026-11-29T21:00:00Z"), true],
    ]);
  });

  test("a day after midnight in the reader's zone is that day, not the server's", () => {
    // 23:30 UTC on 30 November is already 1 December in Berlin.
    const [group] = groupWork([item("night", { starts: "2026-11-30T23:30:00Z" })], NOW, berlin);
    expect(group?.key).toBe("week");
    expect(group?.entries[0]?.day).toBe("2026-12-01");
  });
});
