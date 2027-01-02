import { expect, test } from "bun:test";
import { shardTargetMinutes } from "./run-tests";
import {
  collectJobTimes,
  jobMode,
  medianTimes,
  parseCutSuites,
  parseSuiteTimes,
  recommendShardCount,
  refreshSuiteWeights,
  staleShards,
} from "./test-weights";

test("parses bare and timestamped suite times, ignoring headers and keeping the maximum", () => {
  const log = [
    "=== @k2b/ui ===",
    "=== integration database bootstrap ===",
    "2026-10-19T14:43:16.9438507Z === @k2b/ui ===",
    "2026-10-19T14:43:16.9438507Z === @k2b/ui src/x.browser.test.ts: 5.6s",
    "=== @k2b/ui: 12.3s",
    "=== @k2b/ui: 9.9s",
    "2026-10-19T14:43:16Z === @k2b/ui: 13.1s",
    "=== @k2b/app src/[id]/test: special.browser.test.ts: 2.4s",
    "=== zero: 0s",
    "unrelated output: 8.3s",
    "=== unfinished: 4.2s trailing output",
  ].join("\r\n");
  expect(parseSuiteTimes(log)).toEqual(
    new Map([
      ["@k2b/ui src/x.browser.test.ts", 5.6],
      ["@k2b/ui", 13.1],
      ["@k2b/app src/[id]/test: special.browser.test.ts", 2.4],
      ["zero", 0],
    ]),
  );
});

test("refreshes integration weights from both historical and sharded CI jobs", () => {
  expect(jobMode("integration")).toBe("integration");
  expect(jobMode("integration (3)")).toBe("integration");
  expect(jobMode("unit (2)")).toBe("unit");
  expect(jobMode("webkit (7)")).toBe("browser");
  expect(jobMode("webkit / webkit (7)")).toBe("browser");
  expect(jobMode("integration (Postgres 17, 1/3)")).toBeUndefined();
  expect(jobMode("grids (1)")).toBeUndefined();
  expect(jobMode("integration extra")).toBeUndefined();
});

test("imports completed suites from failed and budget-aborted jobs instead of selecting only green measurements", async () => {
  const jobs = [
    { id: 1, name: "webkit (1)", conclusion: "success" },
    { id: 2, name: "webkit (4)", conclusion: "failure" },
    { id: 3, name: "integration (2)", conclusion: "timed_out" },
    { id: 4, name: "unit (1)", conclusion: "cancelled" },
    { id: 5, name: "grids (1)", conclusion: "success" },
    { id: 6, name: "webkit (5)", conclusion: "skipped" },
  ];
  const logs: Record<number, string> = {
    1: "=== live-turn: 72.7s",
    2: [
      "=== live-turn: 244.5s",
      "=== service-accounts: 101.4s",
      "=== full-width ===",
      "::error::Time budget exhausted during full-width",
    ].join("\n"),
    3: "=== database: 23s",
    4: "=== package: 45s",
  };
  const read = (id: number) => {
    if (!(id in logs)) throw new Error(`unexpected log request: ${id}`);
    return logs[id]!;
  };
  const times = await collectJobTimes(jobs, read);
  expect(times.browser).toEqual(
    new Map([
      ["live-turn", 244.5],
      ["service-accounts", 101.4],
    ]),
  );
  expect(times.integration).toEqual(new Map([["database", 23]]));
  expect(times.unit).toEqual(new Map([["package", 45]]));
  expect((await collectJobTimes(jobs, read, ["browser"])).unit.size).toBe(0);
  await expect(collectJobTimes([{ ...jobs[0], conclusion: null }], read)).rejects.toThrow(
    "expected success, failure, timed_out, or cancelled",
  );
});

test("retains the unexecuted tail after a failed job, prunes deleted suites, and replaces old measurements on refresh", () => {
  const suites = ["live-turn", "full-width", "new-file"].map((name) => ({ name, cwd: "", command: [] }));
  const before = { "live-turn": 72.7, "full-width": 40, deleted: 500 };
  const slow = refreshSuiteWeights(
    suites,
    before,
    new Map([
      ["live-turn", 244.5],
      ["new-file", 6.4],
    ]),
  );
  expect(slow).toEqual({ "full-width": 40, "live-turn": 244.5, "new-file": 6.4 });
  expect(refreshSuiteWeights(suites, slow, new Map([["live-turn", 65]]))).toEqual({ ...slow, "live-turn": 65 });
});

// #6641: with the maximum, one slow runner made twelve suites look three to six times as long as they are.
test("a suite's weight is the median over the runs, so one slow runner cannot set it", () => {
  const runs = [
    new Map([
      ["steady", 100],
      ["grown", 300],
    ]),
    new Map([
      ["steady", 610],
      ["grown", 320],
    ]),
    new Map([
      ["steady", 104],
      ["new-file", 8],
    ]),
  ];
  expect(medianTimes(runs)).toEqual(
    new Map([
      ["steady", 104],
      ["grown", 310],
      ["new-file", 8],
    ]),
  );
  expect(medianTimes(runs.toReversed()).get("steady")).toBe(104);
  expect(medianTimes([]).size).toBe(0);
});

// #4594: a suite that outgrew its stale weight was planned into a full shard and cut there every time; with only
// completed times counting, its weight never moved. The time it ran before the cut is a lower bound of its weight.
test("a suite the time budget cut raises its weight to the time it ran, never lowers it", async () => {
  const log = [
    "2026-11-28T12:53:37.8472033Z === @k2b/ui v2 ===",
    "2026-11-28T12:53:38.0000000Z (pass) a test [1.00ms]",
    "2026-11-28T13:05:34.9911935Z ##[error]Time budget exhausted during @k2b/ui v2; stopping the suite and its descendants",
    "2026-11-28T13:05:35.0000000Z === @k2b/ui other: 12.5s",
  ].join("\n");
  const cut = parseCutSuites(log);
  expect([...cut.keys()]).toEqual(["@k2b/ui v2"]);
  expect(cut.get("@k2b/ui v2")).toBeCloseTo(717.1, 0);
  // a cut suite has no completed time
  expect(parseSuiteTimes(log).has("@k2b/ui v2")).toBe(false);
  const suites = ["@k2b/ui v2", "slow"].map((name) => ({ name, cwd: "", command: [] }));
  expect(
    refreshSuiteWeights(
      suites,
      { "@k2b/ui v2": 441.9, slow: 900 },
      new Map(),
      new Map([
        ["@k2b/ui v2", 717.1],
        ["slow", 300],
      ]),
    ),
  ).toEqual({
    "@k2b/ui v2": 717.1,
    slow: 900,
  });
  // a completed time still replaces both
  expect(refreshSuiteWeights(suites, { "@k2b/ui v2": 441.9 }, new Map([["@k2b/ui v2", 760]]), new Map([["@k2b/ui v2", 717.1]]))).toEqual({
    "@k2b/ui v2": 760,
  });
  // the job reader returns the lower bounds beside the times
  const jobs = [{ id: 1, name: "unit (12)", conclusion: "failure" }];
  expect((await collectJobTimes(jobs, () => log, ["unit"])).cut.unit.get("@k2b/ui v2")).toBeCloseTo(717.1, 0);
});

test("recommends matrices beyond eight shards and refuses an indivisible oversized suite", () => {
  const suites = Array.from({ length: 18 }, (_, index) => ({ name: `file-${index}`, cwd: "", command: [] }));
  const weights = Object.fromEntries(suites.map((suite) => [suite.name, 450]));
  expect(recommendShardCount(suites, weights)).toBe(9);
  expect(recommendShardCount(suites, { ...weights, "file-0": 901 })).toBeUndefined();
  expect(recommendShardCount([], {})).toBeUndefined();
});

test("WebKit recommendations reserve slowdown headroom instead of planning to the unit target", () => {
  const suites = Array.from({ length: 15 }, (_, index) => ({ name: `file-${index}`, cwd: "", command: [] }));
  const weights = Object.fromEntries(suites.map((suite) => [suite.name, 400]));
  expect(recommendShardCount(suites, weights)).toBe(8);
  const target = shardTargetMinutes(true);
  expect(target).toBe(11);
  expect(recommendShardCount(suites, weights, target)).toBe(15);
  expect(recommendShardCount(suites, { ...weights, "file-0": 661 }, target)).toBeUndefined();
});

test("names a shard only when its measured suite times exceed 1.2 times its weights (#6641)", () => {
  const suites = ["big", "other", "small", "new"].map((name) => ({ name, cwd: "", command: [] }));
  // Two shards: "big" alone, and the three others, the unmeasured "new" at the table's median.
  const weights = { big: 600, other: 200, small: 100 };
  const report = (times: Record<string, number>) => staleShards("unit", suites, weights, new Map(Object.entries(times)), 2);

  expect(report({ big: 720, other: 240, small: 120, new: 240 })).toEqual([]);
  // A suite CI has not run counts at its weight, so it neither hides nor causes a finding.
  expect(report({})).toEqual([]);
  expect(report({ big: 730, other: 200, small: 100 })).toEqual([
    "- unit shard 1/2: 730 s measured, 600 s planned (1.22x). `big` 730 s instead of 600 s",
  ]);
  // The whole table took only 1.18 times its weights here; only the shard shows the grown suite.
  expect(report({ big: 600, other: 380, small: 110, new: 210 })).toEqual([
    "- unit shard 2/2: 700 s measured, 500 s planned (1.40x). `other` 380 s instead of 200 s, `small` 110 s instead of 100 s, `new` 210 s instead of 200 s",
  ]);
});
