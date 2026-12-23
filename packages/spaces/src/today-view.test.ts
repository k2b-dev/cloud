import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { bindView, blocksText, validateBlocks } from "@k2b/cloud/blocks";
import type { DashboardWidgetSize } from "@k2b/cloud/contracts";
import { type SpacesToday, spacesTodayAnswer } from "./today-view";

const now = new Date("2026-12-02T10:12:00Z");
// the answer reads the time it is given; the clock stands at the same moment, so nothing depends on the day of the run
beforeEach(() => setSystemTime(now));
afterEach(() => setSystemTime());
const dateConfig = { locale: "de", timeZone: "Europe/Berlin", firstDayOfWeek: 1 as const };
const event = (index: number, change: Partial<SpacesToday["events"][number]> = {}): SpacesToday["events"][number] => ({
  id: `ev${index}`,
  spaceId: "sp1",
  spaceName: "Werkstatt",
  spaceColor: "#2563eb",
  title: `Termin ${index}`,
  startsAt: "2026-12-02T07:30:00.000Z",
  endsAt: "2026-12-02T08:30:00.000Z",
  ...change,
});
const todo = (index: number, change: Partial<SpacesToday["todos"][number]> = {}): SpacesToday["todos"][number] => ({
  id: `td${index}`,
  spaceId: "sp1",
  spaceName: "Werkstatt",
  spaceColor: null,
  title: `Aufgabe ${index}`,
  deadline: "2026-11-30",
  priority: "urgent",
  ...change,
});
const draw = (day: Partial<SpacesToday>, size: DashboardWidgetSize | undefined) => {
  const answer = spacesTodayAnswer(
    { openTodoCount: 14, urgentCount: 3, events: [], todos: [], ...day },
    { locale: "de", size, dateConfig, now },
  );
  return { answer, blocks: bindView(answer.view!, []).blocks };
};
const context = { appId: "spaces", appPrefixes: ["/app/spaces"] };

test("every answer stands in its tile, in a result and in a search preview", () => {
  for (const size of ["medium", "large"] as const)
    for (const day of [
      { events: [event(1), event(2, { title: "x".repeat(500), spaceColor: "red" })], todos: [todo(1), todo(2), todo(3)] },
      { events: [event(1, { startsAt: "2026-12-02T22:50:00.000Z", endsAt: "2026-12-03T01:00:00.000Z" })] },
      { events: [event(1, { endsAt: null }), event(2, { endsAt: "2026-12-02T07:30:00.000Z" })] },
      { events: [event(1, { startsAt: null, endsAt: null })], todos: [todo(1, { deadline: null, priority: null })] },
      { openTodoCount: 0, urgentCount: 0 },
    ]) {
      const { blocks } = draw(day, size);
      expect(() => validateBlocks(blocks, "widget", { ...context, widgetSize: size })).not.toThrow();
      for (const host of ["result", "preview"] as const) expect(() => validateBlocks(blocks, host, context)).not.toThrow();
    }
});

test("a day with a clock is an agenda, and large draws it as a bar above", () => {
  const day = {
    events: [
      event(1),
      event(2, { startsAt: "2026-12-02T10:00:00.000Z", endsAt: "2026-12-02T11:00:00.000Z", spaceColor: "#c2410c" }),
      event(3, { startsAt: "2026-12-02T13:00:00.000Z", endsAt: "2026-12-02T14:00:00.000Z" }),
    ],
    todos: [todo(1)],
  };
  const { answer, blocks } = draw(day, "large");
  expect(blocks[0]).toMatchObject({
    kind: "Timeline",
    from: 7,
    to: 20,
    now: 11.2,
    spans: [
      { start: 8.5, end: 9.5, label: "Termin 1", color: "#2563eb" },
      { start: 11, end: 12, color: "#c2410c" },
      { start: 14, end: 15 },
    ],
  });
  expect(blocks[1]).toMatchObject({
    kind: "List",
    items: [
      { title: "Termin 1", time: "08:30", state: "past" },
      { title: "Termin 2", time: "11:00", state: "current" },
      { title: "Termin 3", time: "14:00" },
      { title: "Aufgabe 1" },
    ],
  });
  expect(answer.widget).toEqual({ icon: "ti ti-checklist", note: "3 heute · 14 offen · 3 dringend" });
  expect(answer.summary).toBe("3 Termine heute");
  expect(draw(day, "medium").blocks.map(({ kind }) => kind)).toEqual(["List"]);
  expect(draw(day, undefined).blocks).toEqual(blocks);
});

test("an event from yesterday stands with the hours it still takes today, and one that fills the day has no clock", () => {
  const { blocks } = draw(
    {
      events: [
        event(1, { startsAt: "2026-12-01T21:00:00.000Z", endsAt: "2026-12-02T01:00:00.000Z" }),
        event(2, { startsAt: "2026-12-01T23:00:00.000Z", endsAt: "2026-12-03T23:00:00.000Z", allDay: true }),
        event(3, { startsAt: "2026-12-01T08:00:00.000Z", endsAt: "2026-12-04T16:00:00.000Z" }),
        event(4, { startsAt: "2026-12-02T21:00:00.000Z", endsAt: "2026-12-03T01:00:00.000Z" }),
      ],
    },
    "large",
  );
  expect(blocks[0]).toMatchObject({
    kind: "Timeline",
    from: 0,
    to: 24,
    spans: [
      { start: 0, end: 2, label: "Termin 1" },
      { start: 22, end: 24, label: "Termin 4" },
    ],
  });
  if (blocks[1]?.kind !== "List") throw new Error("no rows");
  expect(blocks[1].items.map((row) => (row as { time?: string }).time)).toEqual(["bis 02:00", undefined, undefined, "22:00"]);
});

test("a day without a clock lists its entries with sign and due day, two in medium and six in large", () => {
  const todos = Array.from({ length: 6 }, (_, index) => todo(index, index === 1 ? { priority: "low", deadline: null } : {}));
  const medium = draw({ todos }, "medium");
  expect(medium.blocks[0]).toMatchObject({
    kind: "List",
    items: [
      { title: "Aufgabe 0", space: "Werkstatt", sign: "ti ti-flame", meta: "überfällig" },
      { title: "Aufgabe 1", sign: "ti ti-flag-3" },
    ],
  });
  expect(medium.answer.widget?.note).toBe("14 offen · 3 dringend");
  expect(medium.answer.summary).toBeUndefined();
  const [large] = draw({ todos }, "large").blocks;
  expect(large?.kind === "List" && large.items).toHaveLength(6);
});

test("an entry leads to its Space, and a day with nothing on says so in one sentence", () => {
  const { blocks, answer } = draw({ openTodoCount: 0, urgentCount: 0 }, "medium");
  expect(blocksText(blocks, { locale: "de" })).toBe("Heute steht nichts an. Keine Termine und keine offenen Aufgaben.");
  expect(answer.widget).toEqual({ icon: "ti ti-checklist" });
  expect(blocksText(draw({ todos: [todo(1)] }, "medium").blocks, { locale: "de" })).toContain("/app/spaces/sp1?item=td1");
});

test("a deadline is overdue by the time the answer is given, not by the clock of the run", () => {
  setSystemTime(new Date("2027-01-10T10:00:00Z"));
  const [list] = draw({ todos: [todo(1, { deadline: "2026-12-05" })] }, "medium").blocks;
  if (list?.kind !== "List") throw new Error("no rows");
  expect(list.items[0]).toMatchObject({ title: "Aufgabe 1" });
  // neither overdue nor in another year: the day as the tile's own time sees it
  expect(list.items[0]).toMatchObject({ meta: "Sa., 5. Dez." });
});
