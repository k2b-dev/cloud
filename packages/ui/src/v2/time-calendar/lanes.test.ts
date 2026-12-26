import { expect, test } from "bun:test";
import { planCards, rowsIn } from "./cards";
import { dayOfKey } from "./days";
import { createIndex, type Entry } from "./entries";
import { placeInLanes, planRow } from "./lanes";
import type { TimeCalendarEvent } from "./types";
import { createZone } from "./zone";

const monday = dayOfKey("2027-03-08");
const week = (...events: (Partial<TimeCalendarEvent> & Pick<TimeCalendarEvent, "id" | "start">)[]): readonly Entry[] =>
  createIndex(
    events.map((event) => ({ title: event.id, ...event })),
    { zone: createZone("UTC"), weekStart: 1, locale: "en" },
  ).week(monday);
/** Numbers in a fixed order that look random: the same on every run. */
const seeded = (seed: number) => () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
};

test("bars lead, and each entry takes the first lane that is free on all its days", () => {
  const { placed, lanes } = placeInLanes(
    week(
      { id: "timed", start: "2027-03-10T09:00" },
      { id: "from-before", start: "2027-03-01", end: "2027-03-10" },
      { id: "goes-on", start: "2027-03-12", end: "2027-03-20" },
      { id: "middle", start: "2027-03-09", end: "2027-03-12" },
    ),
    monday,
  );
  expect(placed.map(({ entry, from, to, lane, before, after }) => [entry.id, from, to, lane, before, after])).toEqual([
    ["from-before", 0, 1, 0, true, false],
    ["middle", 1, 3, 1, false, false],
    ["goes-on", 4, 6, 0, false, true],
    ["timed", 2, 2, 0, false, false],
  ]);
  expect(lanes).toBe(2);
});

test("a bar goes away as a whole, and shown and hidden entries together are always all", () => {
  const random = seeded(7);
  for (let round = 0; round < 400; round++) {
    const events = Array.from({ length: Math.floor(random() * 24) }, (_, index) => {
      const day = Math.floor(random() * 9) - 1;
      const key = (at: number) => `2027-03-${String(8 + at).padStart(2, "0")}`;
      return random() < 0.4
        ? { id: `bar ${index}`, start: key(day), end: key(day + 1 + Math.floor(random() * 5)) }
        : { id: `time ${index}`, start: `${key(day)}T${String(Math.floor(random() * 23)).padStart(2, "0")}:00` };
    });
    const entries = week(...events);
    const rows = 1 + Math.floor(random() * 6);
    const omitted = Array.from({ length: 7 }, () => (random() < 0.1 ? 3 : 0));
    const plan = planRow(entries, monday, rows, 7, omitted);
    for (let column = 0; column < 7; column++) {
      const here = plan.shown.filter((item) => item.from <= column && item.to >= column);
      const all = entries.filter((entry) => entry.first <= monday + column && entry.last >= monday + column).length + omitted[column]!;
      expect(here.length + plan.hidden[column]!).toBe(all);
      expect(new Set(here.map((item) => item.lane)).size).toBe(here.length);
      // the lane of "+n more" is free wherever it stands
      if (plan.hidden[column]) expect(here.some((item) => item.lane >= plan.moreLane)).toBe(false);
    }
  }
});

const measure = (text: string) => text.length * 6;
const cards = (weekHeight: number, count: number, extra: Partial<TimeCalendarEvent> = {}, omitted?: number[]) =>
  planCards(
    week(
      { id: "bar", start: "2027-03-08", end: "2027-03-10" },
      ...Array.from({ length: count }, (_, index) => ({
        id: `Weekly planning round ${index}`,
        start: `2027-03-08T${String(8 + index).padStart(2, "0")}:00`,
        lines: ["Hall 2"],
        ...extra,
      })),
    ),
    monday,
    { weekHeight, columnWidth: 140 },
    measure,
    omitted,
  );

test("cards of a day get shorter before anything is left out", () => {
  const forms = [2, 4, 5, 6, 8, 14].map((count) => {
    const { items, hidden } = cards(300, count).days[0]!;
    return [items[0]!.height, items[0]!.lines, items[0]!.place, items.length, hidden].join(" ");
  });
  expect(forms).toEqual(["71 2 true 2 0", "55 1 true 4 0", "39 1 false 5 0", "20 0 false 6 0", "20 0 false 8 0", "20 0 false 10 4"]);
});

test("cards stay inside their week and never overlap", () => {
  for (let height = 120; height < 700; height += 13) {
    for (let count = 0; count < 16; count++) {
      const plan = cards(height, count);
      for (const day of plan.days) {
        let below = 28;
        for (const item of day.items) {
          expect(item.top).toBeGreaterThanOrEqual(below);
          below = item.top + item.height;
        }
        expect(below).toBeLessThanOrEqual(height - 4);
        if (day.hidden) expect(day.moreTop + 20).toBeLessThanOrEqual(height - 4);
      }
      if (!plan.rows) expect(plan.days[0]!.items.length + plan.days[0]!.hidden).toBe(count);
    }
  }
});

test("a full week falls back to rows, and a task or a day with missing entries stays flat", () => {
  expect(cards(70, 3)).toMatchObject({ key: "rows 1", rows: 1 });
  expect(rowsIn(110)).toBe(3);
  expect(cards(300, 1, { kind: "task" }).days[0]!.items[0]).toMatchObject({ height: 20, lines: 0, place: false });
  expect(cards(300, 2, {}, [5, 0, 0, 0, 0, 0, 0]).days[0]).toMatchObject({ hidden: 5, items: [{ height: 20 }, { height: 20 }] });
});
