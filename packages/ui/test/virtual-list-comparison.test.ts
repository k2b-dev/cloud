import { expect, test } from "bun:test";
import {
  allowedRatio,
  buildStates,
  type ComparedList,
  compare,
  comparedLists,
  comparisonJob,
  everyPlace,
  failuresIn,
  fastestPass,
  leastPairs,
  type Measured,
  measuredPairs,
  measuredPasses,
  measuredPlaces,
  measurePairs,
  type Pair,
  report,
  type Side,
  type State,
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
  expect(stepTimes(fastestPass([[4, 4], [4]]))["all steps"]).toBeNaN();
  expect(stepTimes(fastestPass([]))["all steps"]).toBeNaN();
});

test("a cost in every step and one on the slow steps each move a number past the limit", () => {
  // steps between 4 and 5 ms and every twentieth one 9 ms, read from a clock of whole milliseconds as in WebKit
  const steps = Array.from({ length: 300 }, (_, step) => (step % 20 === 7 ? 9 : 4 + (step % 10) / 10));
  const read = (times: readonly number[]) =>
    stepTimes(times.map((time, step) => Math.floor(((step * 7) % 13) / 13 + time) - Math.floor(((step * 7) % 13) / 13)));
  const before = read(steps);
  expect(read(steps.map((time) => time * 1.25))["all steps"] / before["all steps"]).toBeGreaterThan(allowedRatio);
  const slow = read(steps.map((time) => (time === 9 ? time * 1.25 : time)));
  expect(slow["slowest 5 %"] / before["slowest 5 %"]).toBeGreaterThan(allowedRatio);
  expect(slow["all steps"] / before["all steps"]).toBeLessThan(allowedRatio);
  // no steps give no number, and so no comparison
  expect(Object.values(stepTimes([]))).toEqual(Array(5).fill(Number.NaN));
});

const folders = { current: "/current", reference: "/reference" };
const equal: Measured = {
  "all steps": pairs(1, 1, 1, 1, 1),
  "slowest 5 %": pairs(1, 1, 1, 1, 1),
  "steps at the top": pairs(1, 1, 1, 1, 1),
  "steps in the middle": pairs(1, 1, 1, 1, 1),
  "steps at the end": pairs(1, 1, 1, 1, 1),
};

test("a pair holds the times of both checkouts, each from its three passes", async () => {
  const order: Side[] = [];
  const measured = await measurePairs(folders, async (side) => {
    order.push(side);
    return { folder: folders[side], times: measuredPlaces.map(() => (side === "current" ? 5 : 4)) };
  });
  for (const kind of Object.values(measured))
    expect(kind).toEqual(Array.from({ length: measuredPairs }, () => ({ current: 5, reference: 4 })));
  expect(order).toEqual(
    Array.from({ length: measuredPairs * measuredPasses }, (_, turn) =>
      sidesOf(Math.floor(turn / measuredPasses), turn % measuredPasses),
    ).flat(),
  );
  expect(failuresIn({ name: "List at 1440 px", measured })).toContain("List at 1440 px, all steps: +25.0 % per step");
});

test("a pass over the list of the other side, or one that lacks steps, ends the measurement", async () => {
  const times = measuredPlaces.map(() => 4);
  for (const only of ["current", "reference"] as const)
    await expect(measurePairs(folders, async () => ({ folder: folders[only], times }))).rejects.toThrow(
      `scrolled the list of ${folders[only]} instead of`,
    );
  await expect(measurePairs(folders, async (side) => ({ folder: folders[side], times: times.slice(1) }))).rejects.toThrow(
    "took 299 of 300 times",
  );
});

test("the compared steps lie at the top, in the middle and at the end, and a cost in any of them fails", async () => {
  expect(everyPlace).toHaveLength(2000);
  const run = (start: number) => Array.from({ length: 100 }, (_, step) => start + step);
  expect(measuredPlaces).toEqual([...run(0), ...run(950), ...run(1900)]);

  const slower = async (cost: (place: number) => number) =>
    failuresIn({
      name: "List",
      measured: await measurePairs(folders, async (side) => ({
        folder: folders[side],
        times: measuredPlaces.map((place) => (side === "current" ? 4 * cost(place) : 4)),
      })),
    });
  expect(await slower(() => 1)).toEqual([]);
  // twice as slow after the first 1,500 rows
  expect(await slower((place) => (place >= 300 ? 2 : 1))).toEqual([
    "List, all steps: +66.7 % per step",
    "List, slowest 5 %: +100.0 % per step",
    "List, steps in the middle: +100.0 % per step",
    "List, steps at the end: +100.0 % per step",
  ]);
  // a quarter slower in one third only, which moves the mean of all steps by just 8 %
  expect(await slower((place) => (place >= 1900 ? 1.25 : 1))).toContain("List, steps at the end: +25.0 % per step");
  expect(await slower((place) => (place >= 1900 ? 1.25 : 1))).not.toContainEqual(expect.stringContaining("all steps"));
  expect(await slower((place) => (place >= 950 && place < 1050 ? 1.25 : 1))).toContain("List, steps in the middle: +25.0 % per step");
  expect(await slower((place) => (place < 100 ? 1.25 : 1))).toContain("List, steps at the top: +25.0 % per step");
});

const stylesIn = (folder: string) => `styles of ${folder}`;
const build = async (folder: string): Promise<State> => ({ folder, css: stylesIn(folder), client: `script of ${folder}` });

test("both states are built from their own folder, and one state on both sides is refused", async () => {
  expect(await buildStates(folders, build, stylesIn)).toEqual({ current: await build("/current"), reference: await build("/reference") });
  await expect(buildStates({ current: "/current", reference: "/current" }, build, stylesIn)).rejects.toThrow(
    "Both sides are the same checkout",
  );
  // whatever is asked for, the current list comes back
  await expect(buildStates(folders, () => build("/current"), stylesIn)).rejects.toThrow(
    "The reference side was built from /current instead of /reference.",
  );
  await expect(buildStates(folders, async (folder) => ({ ...(await build("/current")), folder }), stylesIn)).rejects.toThrow(
    "The reference side has other styles than its folder.",
  );
  await expect(buildStates(folders, async (folder) => ({ ...(await build(folder)), client: "script" }), stylesIn)).rejects.toThrow(
    "Both sides run the same script",
  );
});

/** Runs the whole job with a browser that only writes down what it is asked for. */
const runJob = async (
  cost: (folder: string, list: ComparedList) => number,
  limits: (list: ComparedList) => boolean = () => true,
  runs: (name: string) => boolean = () => true,
) => {
  const checked: ComparedList[] = [];
  const passes: string[] = [];
  const job = comparisonJob({
    folders: () => folders,
    build,
    stylesIn,
    check: async (list) => {
      checked.push(list);
      if (!limits(list)) throw new Error("too many rows");
    },
    measure: async (state, list) => {
      passes.push(`${list.mode} ${list.width} ${state.folder}`);
      return { folder: state.folder, times: measuredPlaces.map(() => cost(state.folder, list)) };
    },
  });
  await job.prepare();
  const failed: string[] = [];
  for (const { name, run } of job.tests.filter((test) => runs(test.name)))
    await run().catch((error: Error) => {
      failed.push(`${name}: ${error.message}`);
    });
  let summary = "";
  let end = "";
  try {
    job.finish([], (markdown) => {
      summary = markdown;
    });
  } catch (error) {
    end = String(error);
  }
  return { checked, passes, failed, names: job.tests.map(({ name }) => name), summary, end };
};

test("the job checks and compares a list and a table at both widths, each against the reference", async () => {
  const job = await runJob(() => 4);
  const lists = ["list 1440", "table 1440", "list 390", "table 390"];
  expect(job.checked.map(({ mode, width }) => `${mode} ${width}`)).toEqual(lists);
  const count = (pass: string) => job.passes.filter((other) => other === pass).length;
  for (const list of lists)
    for (const folder of ["/current", "/reference"]) expect(count(`${list} ${folder}`)).toBe(measuredPairs * measuredPasses);
  expect(job.passes).toHaveLength(lists.length * 2 * measuredPairs * measuredPasses);
  expect(job.failed).toEqual([]);
  expect(job.end).toBe("");
  expect(job.summary).toStartWith("Every list keeps its limits, and none is slower than the reference allows.");
  expect(new Set(job.names).size).toBe(8);
});

test("one slower list, or one that breaks its limits, fails the job by name", async () => {
  const slower = await runJob((folder, { mode, width }) => (folder === "/current" && mode === "table" && width === 390 ? 5 : 4));
  expect(slower.failed).toHaveLength(1);
  expect(slower.failed[0]).toStartWith(
    "Table at 390 px: a scroll step takes no longer than in the reference: Table at 390 px, all steps: +25.0 %",
  );
  expect(slower.end).toContain("Table at 390 px, all steps: +25.0 % per step");
  expect(slower.end).not.toContain("1440 px");

  const broken = await runJob(
    () => 4,
    ({ name }) => name !== "List at 390 px",
  );
  expect(broken.failed).toEqual(["List at 390 px: 2,000 real frames keep bounded DOM, scroll work and memory: too many rows"]);
  expect(broken.end).toBe("Error: List at 390 px: limits not checked, or not kept");
});

test("a run that leaves tests out fails at its end, although every test that ran has passed", async () => {
  const only = (runs: (name: string) => boolean) =>
    runJob(
      () => 4,
      () => true,
      runs,
    );
  const one = await only((name) => name.startsWith("List at 390 px"));
  expect(one.failed).toEqual([]);
  for (const name of ["List at 1440 px", "Table at 1440 px", "Table at 390 px"]) {
    expect(one.end).toContain(`${name}: limits not checked, or not kept`);
    expect(one.end).toContain(`${name}: not compared`);
    expect(one.summary.split("\n")[0]).toContain(`${name}: not compared`);
  }
  expect(one.end).not.toContain("List at 390 px");
  expect((await only((name) => !name.startsWith("Table at 1440 px: a scroll step"))).end).toBe("Error: Table at 1440 px: not compared");
  expect((await only(() => false)).end.split("\n")).toHaveLength(8);
});

test("a list that is missing, comes twice or belongs to nothing fails the job", () => {
  const names = ["List at 1440 px", "Table at 1440 px", "List at 390 px", "Table at 390 px"];
  expect(comparedLists.map(({ name }) => name)).toEqual(names);
  const all = names.map((name) => ({ name, measured: equal }));
  expect(report(names, all, []).failures).toEqual([]);
  for (const name of names) {
    const { failures, markdown } = report(
      names,
      all.filter((result) => result.name !== name),
      [],
    );
    expect(failures).toEqual([`${name}: not compared`]);
    expect(markdown.split("\n")[0]).toContain(`${name}: not compared`);
    expect(report(names, [...all, { name, measured: equal }], []).failures).toEqual([`${name}: compared 2 times`]);
  }
  expect(report(names, [...all, { name: "List at 800 px", measured: equal }], []).failures).toEqual([
    "List at 800 px: not one of the lists of this job",
  ]);
  expect(report(names, [], []).failures).toHaveLength(4);
});

test("the summary names the slower list and by how much, before the numbers", () => {
  const { failures, markdown } = report(
    comparedLists.map(({ name }) => name),
    [
      { name: "List at 1440 px", measured: { ...equal, "all steps": pairs(1.27, 1.27, 1.27, 1.27, 1.27) } },
      { name: "Table at 1440 px", measured: equal },
      { name: "List at 390 px", measured: equal },
      { name: "Table at 390 px", measured: { ...equal, "all steps": pairs(1, 1, 0.97, 0.97, 0.97) } },
    ],
    ["Processor: made up"],
  );
  expect(failures).toEqual(["List at 1440 px, all steps: +27.0 % per step"]);
  expect(markdown.split("\n")[0]).toContain("List at 1440 px, all steps: +27.0 % per step");
  expect(markdown).toContain("| Table at 390 px | all steps | 9.70 ms | 10.00 ms | −3.0 % | −3.0 % to +0.0 % | 5 | +12.0 % | passed |");
  expect(markdown).toContain("- Processor: made up");
});
