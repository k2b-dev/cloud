import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fitMonthWeek, layoutMonthWeek, MONTH_MAX_LANES, monthLanesHeight, planMonthWeek } from "./calendar-month-layout";

const week = ["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09", "2026-10-10", "2026-10-11"];
const bar = (id: string, firstKey: string, lastKey: string) => ({ item: id, firstKey, lastKey, bar: true });
const single = (id: string, key: string) => ({ item: id, firstKey: key, lastKey: key, bar: false });

describe("month week layout", () => {
  test("draws a long entry as one bar in one lane, torn where the row cuts it, and stacks one-day entries per day", () => {
    const layout = layoutMonthWeek(week, [
      single("kickoff", "2026-10-05"),
      bar("setup", "2026-10-07", "2026-10-13"),
      single("badges", "2026-10-08"),
      bar("trip", "2026-09-30", "2026-10-06"),
      bar("holiday", "2026-10-07", "2026-10-07"),
    ]);
    expect(layout.bars).toEqual([
      // The trip began in the week before, so its bar starts torn in the first column and comes first.
      { item: "trip", startColumn: 0, endColumn: 1, lane: 0, continuesBefore: true, continuesAfter: false },
      // The setup runs into the next week: one bar to the row's end, torn there, before the shorter holiday.
      { item: "setup", startColumn: 2, endColumn: 6, lane: 0, continuesBefore: false, continuesAfter: true },
      { item: "holiday", startColumn: 2, endColumn: 2, lane: 1, continuesBefore: false, continuesAfter: false },
    ]);
    expect(layout.singles).toEqual([["kickoff"], [], [], ["badges"], [], [], []]);
  });

  test("leaves out entries outside the row and keeps the row's order for equal bars", () => {
    const layout = layoutMonthWeek(week, [
      bar("before", "2026-09-28", "2026-10-04"),
      bar("first", "2026-10-09", "2026-10-10"),
      bar("second", "2026-10-09", "2026-10-10"),
      single("after", "2026-10-12"),
    ]);
    expect(layout.bars.map(({ item, lane }) => [item, lane])).toEqual([
      ["first", 0],
      ["second", 1],
    ]);
    expect(layout.singles.flat()).toEqual([]);
  });
});

describe("month week overflow", () => {
  const layout = layoutMonthWeek(week, [
    bar("setup", "2026-10-05", "2026-10-08"),
    single("one", "2026-10-08"),
    single("two", "2026-10-08"),
    single("three", "2026-10-08"),
    single("four", "2026-10-06"),
  ]);

  test("draws everything when every day fits", () => {
    const fit = fitMonthWeek(layout, 4);
    expect(fit.bars.map((piece) => piece.item)).toEqual(["setup"]);
    expect(fit.cells.map(({ top, shown, hidden }) => [top, shown.length, hidden])).toEqual([
      [1, 0, 0],
      [1, 1, 0],
      [1, 0, 0],
      [1, 3, 0],
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ]);
  });

  test("gives only a crowded day's last row to +N and leaves its neighbors whole", () => {
    const fit = fitMonthWeek(layout, 3);
    // Thursday shows the bar and one entry, then "+2"; Tuesday still fits its entry below the bar.
    expect(fit.cells.map(({ shown, hidden }) => [shown, hidden])).toEqual([
      [[], 0],
      [["four"], 0],
      [[], 0],
      [["one"], 2],
      [[], 0],
      [[], 0],
      [[], 0],
    ]);
  });

  test("counts a bar that no longer fits on each of its days instead of cutting it", () => {
    const fit = fitMonthWeek(layout, 1);
    expect(fit.bars).toEqual([]);
    expect(fit.cells.map(({ shown, hidden }) => [shown.length, hidden])).toEqual([
      [0, 1],
      [0, 2],
      [0, 1],
      [0, 4],
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
  });

  test("plans every row count once, so the stylesheet picks one from the cell's height without measuring", () => {
    const plan = planMonthWeek(layout);
    // The bar keeps lane 0 and leaves only with a single row, where Thursday's "+4" needs it.
    expect(plan.bars.map(({ item, style }) => [item, style])).toEqual([
      ["setup", { "--k2b-month-row": "0", "--k2b-month-d0": "none", "--k2b-month-d1": "none" }],
    ]);
    const thursday = plan.cells[3]!;
    expect(thursday.singles.map(({ item, style }) => [item, style])).toEqual([
      ["one", { "--k2b-month-row": "1", "--k2b-month-d0": "none", "--k2b-month-d1": "none", "--k2b-month-d2": "none" }],
      [
        "two",
        { "--k2b-month-row": "2", "--k2b-month-d0": "none", "--k2b-month-d1": "none", "--k2b-month-d2": "none", "--k2b-month-d3": "none" },
      ],
      [
        "three",
        { "--k2b-month-row": "3", "--k2b-month-d0": "none", "--k2b-month-d1": "none", "--k2b-month-d2": "none", "--k2b-month-d3": "none" },
      ],
    ]);
    // "+N" takes the last row of each count that is too small for all four rows, and says how many it holds there.
    expect(thursday.more).toEqual({
      style: {
        "--k2b-month-d1": "flex",
        "--k2b-month-r1": "0",
        "--k2b-month-d2": "flex",
        "--k2b-month-r2": "1",
        "--k2b-month-d3": "flex",
        "--k2b-month-r3": "2",
      },
      counts: [
        { count: 4, style: { "--k2b-month-n1": "contents" } },
        { count: 3, style: { "--k2b-month-n2": "contents" } },
        { count: 2, style: { "--k2b-month-n3": "contents" } },
      ],
    });
    // Tuesday's entry sits below the bar and moves up to row 0 where the bar gives way, yet "+2" holds that row then.
    expect(plan.cells[1]!.singles[0]!.style).toEqual({ "--k2b-month-row": "1", "--k2b-month-d0": "none", "--k2b-month-d1": "none" });
    expect(plan.cells.slice(4).map((cell) => cell.more)).toEqual([null, null, null]);
  });

  test("a row that has room for every entry needs no style beyond each piece's own row", () => {
    const plan = planMonthWeek(layoutMonthWeek(week, [bar("trip", "2026-10-05", "2026-10-06"), single("lunch", "2026-10-06")]));
    // Two rows hold everything; with one, Tuesday needs it for "+2", so the bar gives way on both its days.
    expect(plan.bars[0]!.style).toEqual({ "--k2b-month-row": "0", "--k2b-month-d0": "none", "--k2b-month-d1": "none" });
    expect(plan.cells[1]!.singles[0]!.style).toEqual({ "--k2b-month-row": "1", "--k2b-month-d0": "none", "--k2b-month-d1": "none" });
    expect(planMonthWeek(layoutMonthWeek(week, [])).cells.every((cell) => !cell.singles.length && !cell.more)).toBe(true);
  });

  test("the stylesheet asks for each row count at the height its rows and gaps need", () => {
    const css = readFileSync(resolve(import.meta.dir, "../styles/content-parity.css"), "utf8");
    const queries = [
      ...css.matchAll(/@container k2b-month-lanes \(height >= ([\d.]+)rem\) \{\s*[^{]*\{ display: var\(--k2b-month-d(\d+), flex\)/g),
    ].map(([, height, rows]) => [Number(rows), Number(height)]);
    expect(queries).toEqual(Array.from({ length: MONTH_MAX_LANES }, (_, index) => [index + 1, monthLanesHeight(index + 1)]));
  });
});
