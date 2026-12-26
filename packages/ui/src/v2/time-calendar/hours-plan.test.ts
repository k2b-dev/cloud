import { expect, test } from "bun:test";
import { DAY_MINUTES, dayOfKey, keyOfDay } from "./days";
import { type Entry, readEntry } from "./entries";
import { besideIn, FIRST_ROOMS, type HourDay, isLow, planFirstHours, planHours, planWholeDays, spotStyle } from "./hours-plan";
import type { TimeCalendarEvent } from "./types";
import { createZone } from "./zone";

const berlin = createZone("Europe/Berlin");
const DAY = dayOfKey("2027-03-10");
const KEY = keyOfDay(DAY);
const read = (events: readonly TimeCalendarEvent[]): Entry[] => events.flatMap((event) => readEntry(event, berlin) ?? []);
const at = (id: string, from: string, to: string, rest: Partial<TimeCalendarEvent> = {}): TimeCalendarEvent => ({
  id,
  title: id,
  start: from.length === 5 ? `${KEY}T${from}` : from,
  end: to.length === 5 ? `${KEY}T${to}` : to,
  ...rest,
});
const HOURS = { hourHeight: 52, room: 3 };
const spots = ({ items }: HourDay) =>
  Object.fromEntries(items.map(({ entry, column, span, columns }) => [entry.id, `${column}+${span}/${columns}`]));

/** The rows and columns that the browser makes of an item's style, in px of a day of this size. */
const boxOf = (item: HourDay["items"][number] | HourDay["more"][number], hourHeight: number, column: number) => {
  const [gap, least] = isLow(hourHeight) ? [1, 13] : [2, 16];
  const px = (value: string, whole: number): number => {
    const text = value
      .replaceAll("var(--tcal-gap)", String(gap))
      .replaceAll("var(--tcal-least)", String(least))
      .replaceAll(/([\d.e-]+)%/g, (_, share) => `(${(Number(share) / 100) * whole})`)
      .replaceAll("px", "")
      .replaceAll("calc", "")
      .replaceAll("min(", "Math.min(")
      .replaceAll("max(", "Math.max(");
    return Number(new Function(`return ${text}`)());
  };
  const style = spotStyle(item, "entry" in item && item.entry.task);
  const [left, top] = [px(style.left!, column - 1), px(style.top!, 24 * hourHeight)];
  return { left, top, right: left + px(style.width!, column - 1), bottom: top + px(style.height!, 24 * hourHeight) };
};

/** Made-up days from a seed: long and very short ones, tasks, and some that come from the day before. */
const crowded = (seed: number, count: number): Entry[] => {
  let state = seed;
  const next = (below: number) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
  const clock = (minute: number) =>
    `${keyOfDay(DAY + Math.floor(minute / 1440))}T${new Date((((minute % 1440) + 1440) % 1440) * 60_000).toISOString().slice(11, 16)}`;
  return read(
    Array.from({ length: count }, (_, index) => {
      const from = -120 + 5 * next(300);
      const task = from >= 0 && next(5) === 0;
      return {
        id: `e${index}`,
        title: `Entry ${index}`,
        start: clock(from),
        ...(task ? { kind: "task" as const } : { end: clock(from + 5 * (1 + next(next(3) ? 12 : 60))) }),
        lines: ["Hall 4"],
      };
    }),
  );
};

test("those that overlap stand beside each other and widen where nobody is in the way", () => {
  expect(spots(planHours(read([at("a", "09:00", "10:00"), at("b", "10:00", "11:00")]), DAY, HOURS))).toEqual({ a: "0+1/1", b: "0+1/1" });
  const three = read([
    at("long", "09:00", "12:00"),
    at("early", "09:00", "10:00"),
    at("mid", "09:30", "10:30"),
    at("late", "11:00", "12:00"),
  ]);
  expect(spots(planHours(three, DAY, HOURS))).toEqual({ long: "0+1/3", early: "1+1/3", mid: "2+1/3", late: "1+2/3" });
});

test("what has no room is counted in the last column", () => {
  const four = read([at("a", "09:00", "12:00"), at("b", "09:15", "12:00"), at("c", "09:30", "10:00"), at("d", "09:45", "11:00")]);
  const plan = planHours(four, DAY, { hourHeight: 52, room: 2 });
  expect(spots(plan)).toEqual({ a: "0+1/2" });
  expect(plan.more).toEqual([{ count: 3, flat: false, from: 555, to: 720, column: 1, span: 1, columns: 2 }]);
  expect([73, 74, 141, 142, 186].map(besideIn)).toEqual([1, 2, 2, 3, 4]);
});

test("a count stands only at the times that are too full, and the rest of the day keeps its columns", () => {
  const day = read([
    at("all", "09:00", "17:00"),
    ...["b", "c", "d", "e"].map((id) => at(id, "10:00", "11:00")),
    at("early", "09:00", "10:00"),
    at("late", "14:00", "15:00"),
    at("later", "14:30", "15:30"),
  ]);
  const plan = planHours(day, DAY, HOURS);
  expect(plan.more.map(({ count, from, to, column }) => [count, from, to, column])).toEqual([[3, 600, 660, 2]]);
  expect(spots(plan)).toEqual({ all: "0+1/3", early: "1+2/3", b: "1+1/3", late: "1+1/3", later: "2+1/3" });
});

test("the one that was moved last is never counted, and changes nothing where there is room", () => {
  const full = read(["a", "b", "c", "d", "e", "f"].map((id) => at(id, "10:00", "11:00")));
  for (const { id } of full) {
    for (const room of [1, 2, 3, 5, 6]) {
      const plan = planHours(full, DAY, { hourHeight: 52, room, keep: id });
      const counted = plan.more.reduce((sum, { count }) => sum + count, 0);
      const shown = plan.items.map(({ entry }) => entry.id);
      expect({ id, room, stays: shown.includes(id), all: counted + shown.length }).toEqual({ id, room, stays: true, all: 6 });
    }
  }
  for (const room of [6, 7]) {
    expect(planHours(full, DAY, { hourHeight: 52, room, keep: "f" })).toEqual(planHours(full, DAY, { hourHeight: 52, room }));
  }
  for (let seed = 1; seed <= 40; seed++) {
    const entries = crowded(seed, 3 + seed);
    const here = entries.filter((entry) => !entry.bar && entry.first <= DAY && entry.until >= DAY);
    const keep = here[seed % here.length]!.id;
    const plan = planHours(entries, DAY, { hourHeight: 52, room: 3, keep });
    expect({ seed, stays: plan.items.some(({ entry }) => entry.id === keep) }).toEqual({ seed, stays: true });
  }
});

test("shown and counted are always all, nothing lies on something else, and no line of an hour is covered", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const entries = crowded(seed, 3 + seed);
    for (const hourHeight of [16, 23, 30, 52, 88, 168]) {
      for (const column of [60, 97, 160, 230]) {
        const plan = planHours(entries, DAY, { hourHeight, room: besideIn(column) });
        const here = entries.filter((entry) => !entry.bar && entry.first <= DAY && entry.until >= DAY).length;
        const name = { seed, hourHeight, column };
        expect({ ...name, all: plan.items.length + plan.more.reduce((sum, { count }) => sum + count, 0) }).toEqual({ ...name, all: here });
        const boxes = [...plan.items, ...plan.more].map((item) => ({ item, ...boxOf(item, hourHeight, column) }));
        for (const [index, box] of boxes.entries()) {
          const inside = box.left >= 2.9 && box.right <= column - 3.9 && box.top >= -0.1 && box.bottom <= 24 * hourHeight + 0.1;
          expect({ ...name, inside }).toEqual({ ...name, inside: true });
          const over = boxes
            .slice(index + 1)
            .filter(
              (other) =>
                other.left < box.right - 0.1 &&
                other.right > box.left + 0.1 &&
                other.top < box.bottom - 0.1 &&
                other.bottom > box.top + 0.1,
            );
          expect({ ...name, over: over.length }).toEqual({ ...name, over: 0 });
          if ("entry" in box.item && box.item.entry.task) continue;
          const [first, last] = [Math.floor(box.item.from / 60), Math.ceil(box.item.to / 60)];
          expect({ ...name, lines: box.top > first * hourHeight + 0.9 && box.bottom <= last * hourHeight - 0.9 }).toEqual({
            ...name,
            lines: true,
          });
        }
      }
    }
  }
});

test("an entry past midnight has a part on both days, and one that ends at midnight only one", () => {
  const night = read([at("night", "22:30", `${keyOfDay(DAY + 1)}T01:00`), at("until", "20:00", `${keyOfDay(DAY + 1)}T00:00`)]);
  const [tonight, tomorrow] = [planHours(night, DAY, HOURS), planHours(night, DAY + 1, HOURS)];
  expect(tonight.items.map(({ entry, from, to, before, after }) => [entry.id, from, to, before, after])).toEqual([
    ["until", 1200, DAY_MINUTES, false, false],
    ["night", 1350, DAY_MINUTES, false, true],
  ]);
  expect(tomorrow.items.map(({ entry, from, to, before, after }) => [entry.id, from, to, before, after])).toEqual([
    ["night", 0, 60, true, false],
  ]);
});

test("on days on which the clocks change every entry stands at the times the clock shows", () => {
  const cases = [
    // Forward from 02:00 to 03:00, and an entry across it
    { zone: "Europe/Berlin", day: "2027-03-28", start: "2027-03-28T00:30:00Z", end: "2027-03-28T01:30:00Z", from: 90, to: 210 },
    { zone: "America/New_York", day: "2027-03-14", start: "2027-03-14T06:30:00Z", end: "2027-03-14T07:30:00Z", from: 90, to: 210 },
    // Half an hour, and a day that begins at 01:00
    { zone: "Australia/Lord_Howe", day: "2027-10-03", start: "2027-10-02T15:00:00Z", end: "2027-10-02T16:00:00Z", from: 90, to: 180 },
    { zone: "Africa/Cairo", day: "2027-04-30", start: "2027-04-29T21:30:00Z", end: "2027-04-29T23:00:00Z", from: 0, to: 120 },
    // Back from 03:00 to 02:00: across it, and one that ends on the clock before it begins
    { zone: "Europe/Berlin", day: "2027-10-31", start: "2027-10-30T23:30:00Z", end: "2027-10-31T02:30:00Z", from: 90, to: 210 },
    { zone: "Europe/Berlin", day: "2027-10-31", start: "2027-10-31T00:45:00Z", end: "2027-10-31T01:15:00Z", from: 165, to: 195 },
  ];
  for (const { zone, day, start, end, from, to } of cases) {
    const entry = readEntry({ id: "x", title: "x", start, end }, createZone(zone))!;
    const [item] = planHours([entry], dayOfKey(day), HOURS).items;
    expect({ zone, day, from: item?.from, to: item?.to }).toEqual({ zone, day, from, to });
  }
});

test("a block says as much as fits into it", () => {
  const content = (to: string, hourHeight = 52, rest: Partial<TimeCalendarEvent> = { lines: ["Hall 4"] }) => {
    const { lines, narrowLines, place, tiny } = planHours(read([at("a", "09:00", to, rest)]), DAY, { hourHeight, room: 3 }).items[0]!;
    return { lines, narrowLines, place, tiny };
  };
  expect(content("09:15")).toEqual({ lines: 0, narrowLines: 0, place: false, tiny: true });
  expect(content("09:45", 60)).toEqual({ lines: 1, narrowLines: 1, place: false, tiny: false });
  expect(content("11:00")).toEqual({ lines: 3, narrowLines: 4, place: true, tiny: false });
  expect(content("11:00", 52, {})).toEqual({ lines: 4, narrowLines: 4, place: false, tiny: false });
  expect(content("11:00", 52, { lines: ["Hall 4"], busy: true }).place).toBe(false);
});

test("the row for whole days takes at most four lanes and counts the rest, also what is not there yet", () => {
  const whole = (count: number) =>
    read(Array.from({ length: count }, (_, index) => at(`w${index}`, KEY, keyOfDay(DAY + 2), { allDay: true })));
  const plan = (count: number, omitted: number[] = [0, 0, 0]) => {
    const { lanes, shown, hidden } = planWholeDays(whole(count), DAY - 1, 3, omitted);
    return { lanes, shown: shown.length, hidden };
  };
  expect(plan(0)).toEqual({ lanes: 1, shown: 0, hidden: [0, 0, 0] });
  expect(plan(4)).toEqual({ lanes: 4, shown: 4, hidden: [0, 0, 0] });
  expect(plan(6)).toEqual({ lanes: 4, shown: 3, hidden: [0, 3, 3] });
  expect(plan(1, [0, 5, 0])).toEqual({ lanes: 2, shown: 1, hidden: [0, 5, 0] });
});

test("the first picture is, for every room, the one that the browser draws for it", () => {
  for (let seed = 1; seed <= 20; seed++) {
    const entries = crowded(seed, 4 + seed);
    const first = planFirstHours(entries, DAY, 52);
    for (const room of FIRST_ROOMS) {
      const strip = ({ fits: _fits, ...item }: HourDay["items"][number] | HourDay["more"][number]) => JSON.stringify(item);
      const seen = [...first.items, ...first.more].filter(({ fits }) => !fits || fits.split(" ").includes(String(room)));
      const later = planHours(entries, DAY, { hourHeight: 52, room });
      expect(seen.map(strip).sort()).toEqual([...later.items, ...later.more].map(strip).sort());
    }
  }
});
