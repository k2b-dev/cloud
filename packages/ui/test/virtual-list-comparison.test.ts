import { expect, test } from "bun:test";
import {
  allowedRatio,
  compare,
  fastestPass,
  leastPairs,
  measuredPairs,
  measuredPasses,
  type Pair,
  report,
  sidesOf,
  stepTimes,
} from "./virtual-list-comparison";

const pairs = (...ratios: number[]): Pair[] => ratios.map((ratio) => ({ current: 10 * ratio, reference: 10 }));

test("the limit leaves room for noise and still finds a quarter more time", () => {
  expect(allowedRatio).toBeGreaterThan(1);
  expect(allowedRatio).toBeLessThan(1.25);
  expect(measuredPairs).toBeGreaterThanOrEqual(leastPairs);
  expect(leastPairs).toBeGreaterThanOrEqual(5);
});

test("the median decides, just below and just above the limit", () => {
  const below = compare(pairs(0.9, 1, allowedRatio - 0.001, 1.3, 1.4));
  expect(below).toMatchObject({ passed: true, median: allowedRatio - 0.001 });
  expect(below.ratios).toHaveLength(5);
  expect(compare(pairs(0.9, 1, allowedRatio + 0.001, 1.3, 1.4))).toMatchObject({ passed: false, median: allowedRatio + 0.001 });
  // of an even number of pairs, the two in the middle
  expect(compare(pairs(1, 1, 1.1, 1.2, 1.3, 1.3)).median).toBeCloseTo(1.15);
  expect(compare(pairs(1, 1, 1.1, 1.2, 1.3, 1.3)).passed).toBe(false);
});

test("one wild pair decides nothing, in either direction", () => {
  expect(compare(pairs(1, 1.01, 0.99, 1, 40)).passed).toBe(true);
  expect(compare(pairs(1.25, 1.24, 1.26, 1.25, 0.01)).passed).toBe(false);
});

test("whatever is no proper comparison fails", () => {
  const four = pairs(1, 1, 1, 1);
  expect(compare([])).toMatchObject({ passed: false, problem: "0 of at least 5 pairs" });
  expect(compare(four)).toMatchObject({ passed: false, problem: "4 of at least 5 pairs" });
  const improper: Pair[] = [
    { current: 10 },
    { reference: 10 },
    {},
    { current: 0, reference: 10 },
    { current: 10, reference: 0 },
    { current: 0, reference: 0 },
    { current: Number.NaN, reference: 10 },
    { current: 10, reference: Number.NaN },
    { current: 10, reference: Number.POSITIVE_INFINITY },
    { current: -10, reference: -10 },
  ];
  for (const pair of improper)
    expect(compare([...four, pair, ...four])).toMatchObject({ passed: false, problem: "a pair without a proper time" });
});

test("the sides take turns, and the order changes from pass to pass and from pair to pair", () => {
  const first = Array.from({ length: measuredPairs }, (_, pair) =>
    Array.from({ length: measuredPasses }, (_, pass) => sidesOf(pair, pass)[0]),
  );
  expect(first.flat().filter((side) => side === "current")).toHaveLength((measuredPairs * measuredPasses) / 2);
  for (const [pair, sides] of first.entries()) {
    for (const [pass, side] of sides.entries()) {
      expect(side).not.toBe(first[pair + 1]?.[pass]);
      expect(side).not.toBe(sides[pass + 1]);
      expect(sidesOf(pair, pass).toSorted()).toEqual(["current", "reference"]);
    }
  }
});

test("a slow step counts when it comes back in every pass, not when the machine slowed one pass down", () => {
  expect(
    fastestPass([
      [4, 9, 4, 30],
      [4, 9, 25, 4],
      [40, 10, 4, 4],
    ]),
  ).toEqual([4, 9, 4, 4]);
  // a pass that lacks a step, or no pass at all, gives no number
  expect(stepTimes(fastestPass([[4, 4], [4]])).all).toBeNaN();
  expect(stepTimes(fastestPass([])).all).toBeNaN();
});

test("a cost in every step and one on the slow steps each move a number past the limit", () => {
  // steps between 4 and 5 ms and every twentieth one 9 ms, read from a clock of whole milliseconds as in WebKit
  const steps = Array.from({ length: 600 }, (_, step) => (step % 20 === 7 ? 9 : 4 + (step % 10) / 10));
  const read = (times: readonly number[]) =>
    stepTimes(times.map((time, step) => Math.floor(((step * 7) % 13) / 13 + time) - Math.floor(((step * 7) % 13) / 13)));
  const before = read(steps);
  expect(read(steps.map((time) => time * 1.25)).all / before.all).toBeGreaterThan(allowedRatio);
  const slow = read(steps.map((time) => (time === 9 ? time * 1.25 : time)));
  expect(slow.slowest / before.slowest).toBeGreaterThan(allowedRatio);
  expect(slow.all / before.all).toBeLessThan(allowedRatio);
  // no steps give no number, and so no comparison
  expect(stepTimes([])).toEqual({ all: Number.NaN, slowest: Number.NaN });
});

test("the summary names the slower list and by how much, before the numbers", () => {
  const { failures, markdown } = report(
    [
      { list: "List at 1440 px", steps: "all", pairs: pairs(1.27, 1.27, 1.27, 1.27, 1.27) },
      { list: "Table at 390 px", steps: "all", pairs: pairs(1, 1, 0.97, 0.97, 0.97) },
      { list: "Table at 1440 px", steps: "all", pairs: [] },
    ],
    ["Processor: made up"],
  );
  expect(failures).toEqual(["List at 1440 px, all: +27.0 % per step", "Table at 1440 px, all: no comparison, 0 of at least 5 pairs"]);
  expect(markdown.split("\n")[0]).toContain("List at 1440 px, all: +27.0 % per step");
  expect(markdown).toContain("| Table at 390 px | all | 9.70 ms | 10.00 ms | −3.0 % | −3.0 % to +0.0 % | 5 | +12.0 % | passed |");
  expect(markdown).toContain("- Processor: made up");
});
