import { describe, expect, test } from "bun:test";
import { dates } from "@k2b/stdlib";
import {
  buildDays,
  type CalendarDayHours,
  capBands,
  clockAt,
  type DayEntry,
  type DayGeometry,
  dayGroups,
  dayHeight,
  dayHeightTerms,
  dayKeyOf,
  dayLanes,
  dayMinuteAt,
  dayTopY,
  dayY,
  dayYTerms,
  drawnMinute,
  freeGaps,
  gapProposal,
  instantInDay,
  instantsInDay,
  isoWeek,
  markerLanes,
  minuteInDay,
  placeEntry,
  resizedInDay,
  termsCss,
  wakeMinutes,
} from "./calendar-days";

const hours: CalendarDayHours = [6, 22];
const berlin = { timeZone: "Europe/Berlin" };
const at = (wall: string) => new Date(dates.zonedDateTimeToInstant(wall, "Europe/Berlin", { disambiguation: "compatible" }));
const entry = (id: string, start: string, end: string, extra: Partial<DayEntry<string>> = {}): DayEntry<string> => ({
  item: id,
  start: at(start),
  end: at(end),
  allDay: false,
  marker: false,
  ...extra,
});

test("the grid and host use the ISO week across the year boundary", () => {
  expect(isoWeek("2026-12-27")).toBe(52);
  expect(isoWeek("2026-12-28")).toBe(53);
  expect(isoWeek("2027-01-03")).toBe(53);
  expect(isoWeek("2027-01-04")).toBe(1);
});

describe("the day starts at 06:00", () => {
  test("an instant before six belongs to the night of the day before", () => {
    expect(dayKeyOf(at("2026-10-10T05:59"), hours, berlin)).toBe("2026-10-09");
    expect(dayKeyOf(at("2026-10-10T06:00"), hours, berlin)).toBe("2026-10-10");
    expect(dayKeyOf(at("2026-10-09T23:30"), hours, berlin)).toBe("2026-10-09");
  });

  test("minutes count from six on the wall clock, into the night after midnight", () => {
    expect(minuteInDay("2026-10-09", at("2026-10-09T06:00"), hours, berlin)).toBe(0);
    expect(minuteInDay("2026-10-09", at("2026-10-09T22:30"), hours, berlin)).toBe(990);
    expect(minuteInDay("2026-10-09", at("2026-10-10T02:00"), hours, berlin)).toBe(1200);
    expect(instantInDay("2026-10-09", 1200, hours, berlin).toISOString()).toBe(at("2026-10-10T02:00").toISOString());
    expect(clockAt(1200, hours)).toBe("02:00");
    expect(wakeMinutes(hours)).toBe(960);
  });

  test("an event across midnight that ends by six stays one band of the evening's day", () => {
    const placed = placeEntry(entry("Stage", "2026-10-10T22:30", "2026-10-11T02:00"), hours, berlin);
    expect(placed).toEqual({ kind: "band", bands: [{ key: "2026-10-10", band: { item: "Stage", start: 990, end: 1200 } }] });
  });

  test("an event across six on one calendar date stays bands in both days", () => {
    const event = entry("Early", "2026-10-12T05:30", "2026-10-12T06:30");
    expect(placeEntry(event, hours, berlin)).toEqual({
      kind: "band",
      bands: [
        { key: "2026-10-11", band: { item: "Early", start: 1410, end: 1470 } },
        { key: "2026-10-12", band: { item: "Early", start: -30, end: 30 } },
      ],
    });
    const days = buildDays("2026-10-11", "2026-10-12", [event], hours, berlin);
    expect(days.get("2026-10-11")?.bands).toEqual([{ item: "Early", start: 1410, end: 1470 }]);
    expect(days.get("2026-10-11")?.night).toBe(true);
    expect(days.get("2026-10-12")?.night).toBe(false);
    expect(days.get("2026-10-12")?.bands).toEqual([{ item: "Early", start: -30, end: 30 }]);
    expect(freeGaps(days.get("2026-10-12")!.bands, 960, Number.NEGATIVE_INFINITY)).toEqual([{ start: 30, end: 960, past: false }]);
    expect([...days.values()].map((day) => [day.empty, day.spans.length])).toEqual([
      [false, 0],
      [false, 0],
    ]);
    const morning = buildDays("2026-10-12", "2026-10-12", [event], hours, berlin);
    expect(morning.get("2026-10-12")?.bands).toEqual([{ item: "Early", start: -30, end: 30 }]);
  });

  test("an early event into the afternoon keeps its full times in both days", () => {
    expect(placeEntry(entry("Morning", "2026-10-12T05:00", "2026-10-12T13:00"), hours, berlin)).toEqual({
      kind: "band",
      bands: [
        { key: "2026-10-11", band: { item: "Morning", start: 1380, end: 1860 } },
        { key: "2026-10-12", band: { item: "Morning", start: -60, end: 420 } },
      ],
    });
  });

  test("an event wholly before six stays in the previous day's night", () => {
    expect(placeEntry(entry("Early", "2026-10-12T04:00", "2026-10-12T05:00"), hours, berlin)).toEqual({
      kind: "band",
      bands: [{ key: "2026-10-11", band: { item: "Early", start: 1320, end: 1380 } }],
    });
  });

  test("an event ending exactly at six stays in the evening's day", () => {
    expect(placeEntry(entry("Night", "2026-10-11T23:00", "2026-10-12T06:00"), hours, berlin)).toEqual({
      kind: "band",
      bands: [{ key: "2026-10-11", band: { item: "Night", start: 1020, end: 1440 } }],
    });
  });

  test("a night that runs past six keeps its hours in both days instead of looking all-day", () => {
    const night = entry("Night", "2026-10-12T22:00", "2026-10-13T09:00");
    expect(placeEntry(night, hours, berlin)).toEqual({
      kind: "band",
      bands: [
        { key: "2026-10-12", band: { item: "Night", start: 960, end: 1620 } },
        { key: "2026-10-13", band: { item: "Night", start: -480, end: 180 } },
      ],
    });
    const days = buildDays("2026-10-12", "2026-10-13", [night], hours, berlin);
    expect([...days.values()].map((day) => [day.bands.length, day.spans.length, day.night])).toEqual([
      [1, 0, true],
      [1, 0, false],
    ]);
  });

  test("a date knows the entries in its hours before the day starts, which stand in the night of the day before", () => {
    const early = (...entries: ReturnType<typeof entry>[]) =>
      [...buildDays("2026-10-12", "2026-10-15", entries, hours, berlin).values()].filter((day) => day.early).map((day) => day.key);
    // The night over the date's midnight, and an event that lies wholly before six.
    expect(early(entry("Night", "2026-10-12T23:30", "2026-10-13T01:30"))).toEqual(["2026-10-13"]);
    expect(early(entry("Backup", "2026-10-14T02:00", "2026-10-14T03:00"))).toEqual(["2026-10-14"]);
    // One that ends at midnight or starts at six reaches into no such hours; a long one touches each of its dates.
    expect(early(entry("Dinner", "2026-10-12T19:00", "2026-10-13T00:00"))).toEqual([]);
    expect(early(entry("Early bird", "2026-10-13T06:00", "2026-10-13T08:00"))).toEqual([]);
    expect(early(entry("Trip", "2026-10-12T22:00", "2026-10-14T02:00"))).toEqual(["2026-10-13", "2026-10-14"]);
    // An entry over thousands of years costs no more than the picture's days.
    const started = performance.now();
    expect(early(entry("Forever", "2026-10-13T22:00", "9999-12-31T23:00"))).toEqual(["2026-10-14", "2026-10-15"]);
    expect(performance.now() - started).toBeLessThan(500);
  });

  test("only a timed event of a whole day or longer becomes a bar, also over a clock change", () => {
    const kind = (start: string, end: string) => placeEntry(entry("Trip", start, end), hours, berlin).kind;
    expect(kind("2026-10-12T09:00", "2026-10-13T08:59")).toBe("band");
    expect(kind("2026-10-12T09:00", "2026-10-13T09:00")).toBe("span");
    // 23 real hours on the day summer time starts
    expect(kind("2026-03-28T09:00", "2026-03-29T09:00")).toBe("span");
  });

  test("a bar starting before six starts on its calendar date", () => {
    expect(placeEntry(entry("Trip", "2026-10-12T05:00", "2026-10-13T07:00"), hours, berlin)).toEqual({
      kind: "span",
      span: { item: "Trip", firstKey: "2026-10-12", lastKey: "2026-10-13", marker: false },
    });
  });

  test("an event over several days is a bar of the all-day row", () => {
    const placed = placeEntry(entry("Trip", "2026-10-20T09:00", "2026-10-22T17:00"), hours, berlin);
    expect(placed).toEqual({ kind: "span", span: { item: "Trip", firstKey: "2026-10-20", lastKey: "2026-10-22", marker: false } });
  });

  test("an all-day event ends on the day before its exclusive midnight", () => {
    const placed = placeEntry(entry("Fair", "2026-10-07T00:00", "2026-10-14T00:00", { allDay: true }), hours, berlin);
    expect(placed).toEqual({ kind: "span", span: { item: "Fair", firstKey: "2026-10-07", lastKey: "2026-10-13", marker: false } });
  });
});

describe("clock changes", () => {
  test("the night of the spring change keeps eight rows on the wall clock", () => {
    // 2026-03-29: 02:00 becomes 03:00 in Berlin, so the night has seven real hours.
    const band = placeEntry(entry("Shift", "2026-03-28T22:00", "2026-03-29T06:00"), hours, berlin);
    expect(band).toEqual({ kind: "band", bands: [{ key: "2026-03-28", band: { item: "Shift", start: 960, end: 1440 } }] });
    // A wall time the change skips moves forward, as the clock does.
    expect(instantInDay("2026-03-28", 1230, hours, berlin).toISOString()).toBe("2026-03-29T01:30:00.000Z");
  });

  test("an event in the hour the autumn change repeats keeps its real length", () => {
    // 2026-10-25: 03:00 summer time falls back to 02:00, so 02:30 CEST to 02:15 CET lasts 45 minutes.
    const start = new Date("2026-10-25T00:30:00.000Z");
    const end = new Date("2026-10-25T01:15:00.000Z");
    const placed = placeEntry({ item: "Backup", start, end, allDay: false, marker: false }, hours, berlin);
    expect(placed).toEqual({ kind: "band", bands: [{ key: "2026-10-24", band: { item: "Backup", start: 1230, end: 1275 } }] });
  });

  test("a slot in the skipped spring hour keeps its drawn length when both ends resolve to one instant", () => {
    const slot = instantsInDay("2026-03-28", 1200, 1260, hours, berlin);
    expect([slot.start.toISOString(), slot.end.toISOString()]).toEqual(["2026-03-29T01:00:00.000Z", "2026-03-29T02:00:00.000Z"]);
  });

  test("a slot the spring change cuts into keeps the length it was drawn with", () => {
    // 02:30 to 03:00 does not exist on 2026-03-29; 02:30 moves forward to 03:30, past the end.
    const slot = instantsInDay("2026-03-28", 1230, 1260, hours, berlin);
    expect([slot.start.toISOString(), slot.end.toISOString()]).toEqual(["2026-03-29T01:30:00.000Z", "2026-03-29T02:00:00.000Z"]);
    // Elsewhere a slot is its two wall-clock times.
    const morning = instantsInDay("2026-03-29", 180, 240, hours, berlin);
    expect([morning.start.toISOString(), morning.end.toISOString()]).toEqual([
      at("2026-03-29T09:00").toISOString(),
      at("2026-03-29T10:00").toISOString(),
    ]);
  });

  test("a resized entry in the hour the autumn change repeats keeps the instant of its other edge", () => {
    // 02:15 CET, the second 02:15 of 2026-10-25, to 04:00 CET; its end moves to 05:00.
    const entry = { start: new Date("2026-10-25T01:15:00.000Z"), end: new Date("2026-10-25T03:00:00.000Z") };
    const later = resizedInDay(entry, "end", "2026-10-24", { start: 1215, end: 1380 }, hours, berlin);
    expect([later.start.toISOString(), later.end.toISOString()]).toEqual(["2026-10-25T01:15:00.000Z", "2026-10-25T04:00:00.000Z"]);
    // Its start moves to 03:00 CET; the end stays.
    const shorter = resizedInDay(entry, "start", "2026-10-24", { start: 1260, end: 1320 }, hours, berlin);
    expect([shorter.start.toISOString(), shorter.end.toISOString()]).toEqual(["2026-10-25T02:00:00.000Z", "2026-10-25T03:00:00.000Z"]);
  });

  test("the day after a change still starts at six on the wall clock", () => {
    expect(dayKeyOf(at("2026-10-25T05:59"), hours, berlin)).toBe("2026-10-24");
    expect(minuteInDay("2026-10-25", at("2026-10-25T06:00"), hours, berlin)).toBe(0);
    expect(minuteInDay("2026-03-29", at("2026-03-29T06:00"), hours, berlin)).toBe(0);
  });
});

describe("days", () => {
  test("a night with an entry opens, the others stay folded, and empty days are empty", () => {
    const days = buildDays(
      "2026-10-09",
      "2026-10-12",
      [
        entry("Standup", "2026-10-09T09:15", "2026-10-09T09:30"),
        entry("Deadline", "2026-10-09T23:59", "2026-10-09T23:59", { marker: true }),
        entry("Stage", "2026-10-10T22:30", "2026-10-11T02:00"),
      ],
      hours,
      berlin,
    );
    expect([...days.values()].map((day) => [day.key, day.night, day.empty])).toEqual([
      ["2026-10-09", true, false],
      ["2026-10-10", true, false],
      ["2026-10-11", false, true],
      ["2026-10-12", false, true],
    ]);
    expect(days.get("2026-10-09")?.markers).toEqual([{ item: "Deadline", minute: 1079 }]);
  });

  test("a bar reaches every day it covers inside the range", () => {
    const days = buildDays(
      "2026-10-09",
      "2026-10-11",
      [entry("Fair", "2026-10-07T00:00", "2026-10-11T00:00", { allDay: true })],
      hours,
      berlin,
    );
    expect([...days.values()].map((day) => day.spans.length)).toEqual([1, 1, 0]);
  });

  test("runs of empty days merge, today and the opened day never fold, and an unfolded run shows its days", () => {
    const empty = new Set(["2026-10-10", "2026-10-11", "2026-10-13", "2026-10-14"]);
    const keys = ["2026-10-09", "2026-10-10", "2026-10-11", "2026-10-12", "2026-10-13", "2026-10-14"];
    expect(dayGroups(keys, (key) => empty.has(key), new Set(["2026-10-13"]))).toEqual([
      { kind: "day", key: "2026-10-09" },
      { kind: "empty", keys: ["2026-10-10", "2026-10-11"] },
      { kind: "day", key: "2026-10-12" },
      { kind: "day", key: "2026-10-13" },
      { kind: "empty", keys: ["2026-10-14"] },
    ]);
    // The day the reader opened stays a day of its own.
    expect(dayGroups(keys, (key) => empty.has(key), new Set(["2026-10-01", "2026-10-11"])).slice(1, 3)).toEqual([
      { kind: "empty", keys: ["2026-10-10"] },
      { kind: "day", key: "2026-10-11" },
    ]);
    expect(dayGroups(keys, (key) => empty.has(key), new Set(["2026-10-10", "2026-10-11"])).slice(1, 3)).toEqual([
      { kind: "day", key: "2026-10-10" },
      { kind: "day", key: "2026-10-11" },
    ]);
  });

  test("an empty day whose early hours are taken folds into a row of its own", () => {
    const keys = ["2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16"];
    const taken = (key: string) => key === "2026-10-14";
    expect(dayGroups(keys, () => true, new Set(), 1, taken)).toEqual([
      { kind: "empty", keys: ["2026-10-13"] },
      { kind: "empty", keys: ["2026-10-14"] },
      { kind: "empty", keys: ["2026-10-15", "2026-10-16"] },
    ]);
  });

  test("empty runs split at the configured week start even across the year boundary", () => {
    const keys = ["2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04"];
    for (const start of [0, 1] as const) {
      const split = start === 0 ? 3 : 4;
      expect(dayGroups(keys, () => true, new Set(), start)).toEqual([
        { kind: "empty", keys: keys.slice(0, split) },
        { kind: "empty", keys: keys.slice(split) },
      ]);
    }
  });

  test("empty days that load before an unfolded run fold on their own and leave the run open", () => {
    const unfolded = new Set(["2026-10-10", "2026-10-11"]);
    const keys = ["2026-10-07", "2026-10-08", "2026-10-09", "2026-10-10", "2026-10-11", "2026-10-12"];
    expect(dayGroups(keys, (key) => key !== "2026-10-12", unfolded)).toEqual([
      { kind: "empty", keys: ["2026-10-07", "2026-10-08", "2026-10-09"] },
      { kind: "day", key: "2026-10-10" },
      { kind: "day", key: "2026-10-11" },
      { kind: "day", key: "2026-10-12" },
    ]);
  });
});

describe("free time", () => {
  const bands = [
    { item: "a", start: 195, end: 210 },
    { item: "b", start: 270, end: 315 },
    { item: "c", start: 390, end: 435 },
  ];

  test("lies between the bands of the waking hours", () => {
    expect(freeGaps(bands, 960, Number.NEGATIVE_INFINITY)).toEqual([
      { start: 0, end: 195, past: false },
      { start: 210, end: 270, past: false },
      { start: 315, end: 390, past: false },
      { start: 435, end: 960, past: false },
    ]);
  });

  test("the gap that holds now starts at the next quarter hour, and earlier gaps are past", () => {
    expect(freeGaps(bands, 960, 328)).toEqual([
      { start: 0, end: 195, past: true },
      { start: 210, end: 270, past: true },
      { start: 330, end: 390, past: false },
      { start: 435, end: 960, past: false },
    ]);
  });

  test("leaves out gaps shorter than the minimum", () => {
    expect(freeGaps([{ item: "a", start: 0, end: 950 }], 960, Number.NEGATIVE_INFINITY)).toEqual([]);
    expect(freeGaps([{ item: "a", start: 0, end: 900 }], 960, Number.NEGATIVE_INFINITY, 60)).toEqual([
      { start: 900, end: 960, past: false },
    ]);
  });

  test("creates a short gap whole, a long one for an hour, and a morning from nine", () => {
    expect(gapProposal({ start: 210, end: 270 }, hours)).toEqual([210, 270]);
    expect(gapProposal({ start: 435, end: 960 }, hours)).toEqual([435, 495]);
    expect(gapProposal({ start: 0, end: 960 }, hours)).toEqual([180, 240]);
    expect(gapProposal({ start: 0, end: 200 }, hours)).toEqual([0, 60]);
  });
});

describe("lanes and geometry", () => {
  test("overlapping bands share the width", () => {
    const lanes = dayLanes(
      [
        { item: "a", start: 0, end: 60 },
        { item: "b", start: 30, end: 90 },
        { item: "c", start: 120, end: 130 },
      ],
      20,
    );
    expect(lanes.map((band) => [band.item, band.lane, band.lanes])).toEqual([
      ["a", 0, 2],
      ["b", 1, 2],
      ["c", 0, 1],
    ]);
  });

  test("at most two side by side: an entry takes a free place as soon as one is free, the rest go to the +n of their hour", () => {
    const band = (item: string, start: number, end: number) => ({ item, start, end });
    const { shown, more } = capBands(
      [
        band("a", 600, 720),
        band("b", 600, 660),
        band("c", 610, 700),
        band("d", 620, 680),
        // b's place is free again at 11:00: e takes it instead of collapsing
        band("e", 660, 720),
        band("f", 670, 690),
        band("g", 800, 860),
      ],
      { minimum: 20, max: 2, chip: 28, title: 20 },
    );
    expect(shown.map((entry) => [entry.item, entry.lane, entry.lanes, entry.more ?? false, entry.beside ?? false])).toEqual([
      ["a", 0, 2, true, true],
      // starts with a: a and b stay side by side also in a narrow column
      ["b", 1, 2, true, true],
      // an hour after a: in a narrow column it lies over a, indented
      ["e", 1, 2, true, false],
      // alone, with the whole width and no +n beside it
      ["g", 0, 1, false, false],
    ]);
    expect(more.map((entry) => [entry.minute, entry.bands.map((each) => each.item)])).toEqual([
      [610, ["c", "d"]],
      [670, ["f"]],
    ]);
    // within the cap nothing collapses
    expect(capBands([band("a", 600, 660), band("b", 610, 670)], { minimum: 20, max: 2, chip: 28, title: 20 }).more).toEqual([]);
  });

  test('a "+n" is as tall as `chip` minutes: closer ones join it, and a band that its height reaches leaves it room', () => {
    const band = (item: string, start: number, end: number) => ({ item, start, end });
    const close = capBands([band("a", 470, 480), band("b", 470, 480), band("c", 470, 480), band("d", 485, 490)], {
      minimum: 20,
      max: 2,
      chip: 28,
      title: 20,
    });
    // d starts 15 minutes after c, inside c's "+n": one "+2" instead of two chips over each other
    expect(close.more.map((entry) => [entry.minute, entry.bands.map((each) => each.item)])).toEqual([[470, ["c", "d"]]]);
    const { shown, more } = capBands(
      [
        band("a", 600, 610),
        band("b", 600, 610),
        band("c", 600, 610),
        // starts after every entry before it has ended, but where the "+1" from 10:00 is still drawn
        band("f", 622, 700),
        band("g", 800, 860),
      ],
      { minimum: 20, max: 2, chip: 28, title: 20 },
    );
    expect(more.map((entry) => [entry.minute, entry.bands.map((each) => each.item)])).toEqual([[600, ["c"]]]);
    expect(shown.map((entry) => [entry.item, entry.more ?? false])).toEqual([
      ["a", true],
      ["b", true],
      ["f", true],
      ["g", false],
    ]);
  });

  test('in the open night, drawn at half the height, a "+n" covers twice the minutes', () => {
    const band = (item: string, start: number, end: number) => ({ item, start, end });
    // 07:00 to 21:00 awake; 22:00 and 22:40 are 20 drawn minutes apart in the open night, less than a "+n" is tall
    const night = [900, 900, 900, 940, 940, 940].map((start, index) => band(String.fromCharCode(97 + index), start, start + 30));
    const options = { minimum: 20, max: 2, chip: 28, title: 20, drawn: (minute: number) => drawnMinute(minute, 840, true) };
    expect(capBands(night, options).more.map((entry) => [entry.minute, entry.bands.map((each) => each.item)])).toEqual([[900, ["c", "f"]]]);
  });

  test("where later bands lie over earlier ones, each band knows where the first one over it starts", () => {
    const band = (item: string, start: number, end: number) => ({ item, start, end });
    const { shown } = capBands([band("a", 540, 660), band("b", 545, 600), band("c", 600, 690), band("d", 700, 720)], {
      minimum: 20,
      max: 2,
      chip: 33,
      title: 33,
    });
    expect(shown.map((entry) => [entry.item, entry.beside ?? false, entry.coveredAt ?? null])).toEqual([
      // a and b start together: side by side, until c lies over a at 10:00
      ["a", true, 600],
      ["b", true, null],
      ["c", false, null],
      ["d", false, null],
    ]);
  });

  test("deadlines whose pills would cover each other share the width; one alone keeps it", () => {
    const marker = (item: string, minute: number) => ({ item, minute });
    const lanes = markerLanes(
      [marker("a", 660), marker("b", 660), marker("c", 680), marker("d", 720), marker("e", 960), marker("f", 1010)],
      960,
    );
    expect(lanes.map((entry) => [entry.item.item, entry.lane, entry.lanes])).toEqual([
      ["a", 0, 3],
      ["b", 1, 3],
      ["c", 2, 3],
      ["d", 0, 1],
      // The open night is half as tall, so 50 minutes there are as close as 25 in the waking hours.
      ["e", 0, 2],
      ["f", 1, 2],
    ]);
  });

  test("an open night is half as tall below its bar; a folded one is a row", () => {
    const open: DayGeometry = { hour: 56, nightHour: 28, nightBar: 32, fold: 40, wake: 960, expanded: true };
    expect(dayY(open, 60)).toBe(56);
    expect(dayY(open, 960)).toBe(896);
    expect(dayTopY(open, 960)).toBeCloseTo(928);
    expect(dayY(open, 1440)).toBe(896 + 32 + 8 * 28);
    expect(dayHeight(open)).toBe(896 + 32 + 224);
    expect(dayMinuteAt(open, 896 + 32 + 56)).toBe(1080);
    expect(dayMinuteAt(open, 100)).toBeCloseTo(107.14, 1);
    const folded = { ...open, expanded: false };
    expect(dayHeight(folded)).toBe(936);
    expect(dayMinuteAt(folded, 920)).toBe(960);
  });
});

describe("terms", () => {
  test("say the same as the pixel geometry", () => {
    const open: DayGeometry = { hour: 56, nightHour: 28, nightBar: 32, fold: 40, wake: 960, expanded: true };
    const pixels = (terms: readonly number[]) => terms[0]! * 56 + terms[1]! * 28 + terms[2]! * 32 + terms[3]! * 40;
    for (const minute of [0, 90, 960, 1020, 1440]) {
      expect(pixels(dayYTerms(960, true, minute))).toBeCloseTo(dayY(open, minute));
      expect(pixels(dayYTerms(960, false, minute))).toBeCloseTo(dayY({ ...open, expanded: false }, minute));
    }
    expect(pixels(dayHeightTerms(960, false))).toBe(dayHeight({ ...open, expanded: false }));
    expect(termsCss([1.5, 0, 0, 0])).toBe("calc(1.5 * var(--k2b-calendar-hour))");
    expect(termsCss([0, 0, 0, 0])).toBe("0px");
  });
});
