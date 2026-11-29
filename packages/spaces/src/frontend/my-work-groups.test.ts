import { describe, expect, test } from "bun:test";
import type { OverviewWork } from "../overview-contracts";
import { groupWork, nowIndex } from "./my-work-groups";

type Item = OverviewWork["items"][number];
const item = (shortId: string, at: Partial<Item>): Item => ({
  shortId,
  spaceShortId: "Space1",
  spaceName: "Planning",
  spaceColor: null,
  title: shortId,
  priority: null,
  startsAt: null,
  endsAt: null,
  deadline: null,
  deadlineAllDay: false,
  canWrite: true,
  ...at,
});
// Monday 30 November 2026, 10:40 in Berlin: the week ends on Sunday 6 December.
const NOW = "2026-11-30T10:40:00+01:00";
const berlin = { timeZone: "Europe/Berlin", locale: "en", firstDayOfWeek: 1 } as const;

describe("My work groups", () => {
  test("overdue, today as a timeline, the rest of the week, later; no date last", () => {
    const groups = groupWork(
      [
        item("later", { deadline: "2026-12-14", deadlineAllDay: true }),
        item("undated", {}),
        item("sunday", { deadline: "2026-12-06", deadlineAllDay: true }),
        item("tuesday", { deadline: "2026-12-01", deadlineAllDay: true }),
        item("noon", { deadline: "2026-11-30T12:00:00+01:00" }),
        item("allday", { deadline: "2026-11-30", deadlineAllDay: true }),
        item("meeting", { startsAt: "2026-11-30T09:30:00+01:00", endsAt: "2026-11-30T10:00:00+01:00" }),
        item("late", { deadline: "2026-11-26", deadlineAllDay: true }),
        item("later", { deadline: "2026-12-14", deadlineAllDay: true }),
      ],
      NOW,
      berlin,
    );
    expect(groups.map((group) => [group.key, group.entries.map((entry) => entry.item.shortId)])).toEqual([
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

  test("a day after midnight in the reader's zone is that day, not the server's", () => {
    // 23:30 UTC on 30 November is already 1 December in Berlin.
    const [group] = groupWork([item("night", { startsAt: "2026-11-30T23:30:00Z", endsAt: null })], NOW, berlin);
    expect(group?.key).toBe("week");
    expect(group?.entries[0]?.day).toBe("2026-12-01");
  });
});
