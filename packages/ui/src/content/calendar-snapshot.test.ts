import { describe, expect, test } from "bun:test";
import type { CalendarEvent } from "./Calendar";
import { addDayKeys, buildDays, DAY_PHONE_HOUR_PX, planDayBands, WEEK_PHONE_HOUR_PX } from "./calendar-days";
import { type MonthItem, monthItems, normalizeEvents, timeEntries } from "./calendar-events";
import { fitMonthWeek, layoutMonthWeek, MONTH_MAX_LANES } from "./calendar-month-layout";
import { calendarReachesBeforeDay, planCalendarSnapshot } from "./calendar-snapshot";

const context = { timeZone: "UTC", firstDayOfWeek: 1 as const };
const first = "2026-10-26";
const weeks = Array.from({ length: 6 }, (_, index) => addDayKeys(first, index * 7));

/** Fixed seeds exercise dense overlapping bands, spanning bars, all-day entries, and markers without today's clock. */
const eventsFor = (seed: number, days: number, count: number): CalendarEvent[] => {
  let state = seed + 1;
  const next = (max: number) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % max;
  };
  return Array.from({ length: count }, (_, index) => {
    const key = addDayKeys(first, next(days));
    const kind = next(6);
    const hour = 8 + next(5);
    return kind < 2
      ? { id: String(index), title: `Bar ${index}`, start: key, end: addDayKeys(key, 1 + next(14)), allDay: true }
      : {
          id: String(index),
          title: `Entry ${index}`,
          start: `${key}T${String(hour).padStart(2, "0")}:00:00Z`,
          end: `${key}T${String(hour + 1 + next(4)).padStart(2, "0")}:00:00Z`,
          ...(kind === 2 ? { display: "marker" as const } : {}),
        };
  });
};

const monthLayouts = (entries: MonthItem[]) => {
  return weeks.map((first) => {
    const keys = Array.from({ length: 7 }, (_, index) => addDayKeys(first, index));
    const layout = layoutMonthWeek(
      keys,
      entries.map((item) => ({ item, firstKey: item.firstKey, lastKey: item.lastKey, bar: item.bar })),
    );
    return { keys, layout };
  });
};

const monthCounts = (layouts: ReturnType<typeof monthLayouts>, omitted: Record<string, number>, rows: number) => {
  const counts: Record<string, number> = {};
  for (const { keys, layout } of layouts) {
    const fit = fitMonthWeek(
      layout,
      rows,
      keys.map((key) => omitted[key] ?? 0),
    );
    keys.forEach((key, day) => {
      if (fit.cells[day]!.hidden) counts[key] = fit.cells[day]!.hidden;
    });
  }
  return counts;
};

describe("pure calendar snapshot planner", () => {
  test("the planner bundle imports neither Solid nor DOM code", async () => {
    const build = await Bun.build({
      entrypoints: [new URL("./calendar-snapshot.ts", import.meta.url).pathname],
      target: "bun",
      packages: "external",
    });
    expect(build.success).toBe(true);
    const bundled = await build.outputs[0]!.text();
    expect(bundled).not.toContain("solid-js");
    expect(bundled).not.toMatch(/\b(document|window|getComputedStyle)\b/);
  });

  test("shared source dates preserve exclusive all-day ends, marker times, and default durations", () => {
    const events: CalendarEvent[] = [
      { id: "span", title: "Span", start: "2026-10-31", end: "2026-11-02", allDay: true },
      { id: "point", title: "Point", start: "2026-11-01T10:00:00Z", display: "marker" },
      { id: "hour", title: "Hour", start: "2026-11-01T10:00:00Z" },
      { id: "invalid", title: "Invalid", start: new Date(Number.NaN) },
    ];
    const normalized = normalizeEvents(events, context);
    expect(normalized.filter((event) => event.id === "span").map((event) => event.dayKey)).toEqual(["2026-10-31", "2026-11-01"]);
    const entries = timeEntries(events, context);
    expect(entries.map((entry) => entry.item.id)).toEqual(["span", "point", "hour"]);
    expect(entries[1]!.end.getTime()).toBe(entries[1]!.start.getTime());
    expect(entries[2]!.end.getTime() - entries[2]!.start.getTime()).toBe(3_600_000);
  });

  test("the shared day-band plan opens occupied nights and keeps the two-lane cap", () => {
    const hours = [7, 21] as const;
    const events = ["a", "b", "c"].map((id) => ({ id, title: id, start: "2026-10-26T23:00:00Z", end: "2026-10-26T23:30:00Z" }));
    const model = buildDays(first, first, timeEntries(events, context), hours, context).get(first)!;
    expect(model.night).toBe(true);
    const fit = planDayBands(model, hours, model.night, WEEK_PHONE_HOUR_PX);
    expect(fit.shown.map((band) => band.item.id)).toEqual(["a", "b"]);
    expect(fit.more.flatMap((more) => more.bands.map((band) => band.item.id))).toEqual(["c"]);
    expect(planDayBands(model, hours, false, WEEK_PHONE_HOUR_PX)).toEqual({ shown: [], more: [] });
  });

  test("an empty month is empty and reads no clock", () => {
    expect(planCalendarSnapshot({ view: "month", date: first, events: [], timeZone: "UTC" })).toEqual({ shownIds: [], omittedByDay: {} });
  });

  test("month snapshots retain singles a shorter cell draws when a high spanning bar is hidden", () => {
    const events: CalendarEvent[] = [
      ...Array.from({ length: 14 }, (_, index) => ({
        id: `early${index}`,
        title: `Early ${index}`,
        start: "2026-11-23",
        end: "2026-11-25",
        allDay: true,
      })),
      { id: "long", title: "Long", start: "2026-11-24", end: "2026-11-30", allDay: true },
      ...Array.from({ length: 6 }, (_, index) => ({
        id: `single${index}`,
        title: `Single ${index}`,
        start: `2026-11-29T${String(8 + index).padStart(2, "0")}:00:00Z`,
      })),
    ];
    const snapshot = planCalendarSnapshot({ view: "month", date: "2026-11-25", events, dateConfig: context });
    expect(snapshot.shownIds).toContain("single5");
    expect(snapshot.omittedByDay["2026-11-29"]).toBeUndefined();
  });

  test("seeded month snapshots preserve per-day +N at every supported height", () => {
    for (let seed = 0; seed < 32; seed++) {
      const events = eventsFor(seed, 42, 240);
      const snapshot = planCalendarSnapshot({
        view: "month",
        date: first,
        events,
        dateConfig: context,
        range: { from: first, to: "2026-12-07" },
      });
      const shown = new Set(snapshot.shownIds);
      const entries = monthItems(normalizeEvents(events, context));
      const full = monthLayouts(entries);
      const partial = monthLayouts(entries.filter((item) => shown.has(item.event.id)));
      for (let rows = 1; rows <= MONTH_MAX_LANES; rows++) {
        const actual = monthCounts(partial, snapshot.omittedByDay, rows);
        const expected = monthCounts(full, {}, rows);
        const changes = [...new Set([...Object.keys(actual), ...Object.keys(expected)])]
          .filter((key) => actual[key] !== expected[key])
          .map((key) => [key, actual[key], expected[key]]);
        expect({ seed, rows, changes }).toEqual({ seed, rows, changes: [] });
      }
    }
  }, 60_000);

  for (const view of ["week", "day"] as const)
    test(`seeded ${view} snapshots preserve summed +N per day`, () => {
      const hours = [7, 21] as const;
      const last = addDayKeys(first, view === "week" ? 6 : 0);
      const countsOf = (events: CalendarEvent[], omitted: Record<string, number>) => {
        const counts: Record<string, number> = {};
        const days = buildDays(first, last, timeEntries(events, context), hours, context);
        for (const [key, model] of days) {
          const fit = planDayBands(model, hours, model.night, view === "day" ? DAY_PHONE_HOUR_PX : WEEK_PHONE_HOUR_PX);
          const count = fit.more.reduce((sum, more) => sum + more.bands.length, omitted[key] ?? 0);
          if (count) counts[key] = count;
        }
        return counts;
      };
      for (let seed = 0; seed < 100; seed++) {
        const events = eventsFor(seed, view === "week" ? 7 : 1, 150);
        const snapshot = planCalendarSnapshot({ view, dayHours: hours, date: first, events, dateConfig: context });
        const shown = new Set(snapshot.shownIds);
        expect({
          seed,
          counts: countsOf(
            events.filter((event) => shown.has(event.id)),
            snapshot.omittedByDay,
          ),
        }).toEqual({ seed, counts: countsOf(events, {}) });
      }
    });
});

test("a day says that the night before still takes hours of it, by the rule the day view draws", () => {
  const berlin = { timeZone: "Europe/Berlin" };
  const night: CalendarEvent[] = [
    { id: "Night1", title: "Night", start: "2026-12-26T23:30:00+01:00", end: "2026-12-27T01:30:00+01:00" },
    { id: "Trip01", title: "Trip", start: "2026-12-28T00:00:00+01:00", end: "2026-12-29T00:00:00+01:00", allDay: true },
  ];
  const busy = (day: string) => calendarReachesBeforeDay(night, day, [6, 22], berlin);
  expect(["2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29"].map(busy)).toEqual([false, true, false, false]);
  expect(calendarReachesBeforeDay([], "2026-12-27", [6, 22], berlin)).toBe(false);
});
