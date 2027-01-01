import { describe, expect, test } from "bun:test";
import { type Comparison, compare, formatReport, type Graph, openNotes, parseJobLog, reachedBy, type Verdict } from "./compare-slow-job";
import { stoppedNotice, type TestWeights } from "./run-tests";
import { parseCutSuites } from "./test-weights";

// Made-up packages: a depends on b, b on c. A test of a reads d without declaring it, and d depends on e. A test of b reads f.
const pack = (name: string, dependsOn: string[] = [], references: string[] = []) => ({ name, dependsOn, references });
const graph: Graph = new Map([
  ["packages/a", pack("@x/a", ["packages/b"], ["packages/d"])],
  ["packages/b", pack("@x/b", ["packages/c"], ["packages/f"])],
  ["packages/c", pack("@x/c")],
  ["packages/d", pack("@x/d", ["packages/e"])],
  ["packages/e", pack("@x/e")],
  ["packages/f", pack("@x/f")],
]);
const weights: TestWeights = { browser: {}, unit: { "@x/a one": 200, "@x/a two": 200 }, integration: {} };

const head = "a".repeat(40);
const base = "b".repeat(40);
const tested = "c".repeat(40);

/** What one test prints: its time, and for a red one the lines before and after its `(fail)`. */
type Entry = { name: string; seconds: number; file?: string; red?: { before?: string[]; after?: string[] } };
type Job = {
  start?: string;
  shard?: string;
  workspaces?: string;
  suites: { name: string; tests: Entry[]; summary?: string[]; brokeOff?: boolean }[];
  /** The time budget runs out while the last suite runs, this long after its last result. */
  cut?: { after: number; ending?: string[] };
  ending?: string[];
  checkout?: string[];
};

/** The last line that Bun prints for a test process, unless the process breaks off. */
const ran = (tests: number) => `Ran ${tests} tests across 1 file. [200.00s]`;

const pullRequest = [
  `[command]/usr/bin/git -c protocol.version=2 fetch --depth=1 origin +${tested}:refs/remotes/pull/7/merge`,
  `HEAD is now at ccccccc Merge ${head} into ${base}`,
];

const jobLog = ({
  start = "2026-12-30T03:00:00Z",
  shard = "4/9",
  workspaces = "all",
  suites,
  cut,
  ending,
  checkout = pullRequest,
}: Job): string => {
  let at = Date.parse(start);
  const lines: string[] = [];
  const print = (...texts: string[]) => {
    for (const text of texts) lines.push(`${new Date(at).toISOString().replace("Z", "0000Z")} ${text}`);
  };
  print(...checkout, `$ bun --no-env-file scripts/run-tests.ts --shard "${shard}" --workspaces ${workspaces} --max-minutes "20"`);
  print(`shard ${shard}: ${suites.length} suites, about 6.7 min by scripts/test-weights.json`);
  const began = at;
  const failed: string[] = [];
  for (const [index, suite] of suites.entries()) {
    const from = at;
    print(`=== ${suite.name} ===`, "$ bun test --timeout 30000", "bun test v1.4.4 (38afee6c8)", "##[group]src/x.test.ts:");
    let current = "src/x.test.ts";
    for (const { name, seconds, red, file = "src/x.test.ts" } of suite.tests) {
      if (file !== current) print(`##[group]${file}:`);
      current = file;
      at += seconds * 1000;
      if (red) print(...(red.before ?? []), `(fail) ${name} [${(seconds * 1000).toFixed(2)}ms]`, ...(red.after ?? []));
      else print(`(pass) ${name} [${(seconds * 1000).toFixed(2)}ms]`);
    }
    if (cut && index === suites.length - 1) {
      at += cut.after * 1000;
      print(`##[error]Time budget exhausted during ${suite.name}; stopping the suite and its descendants`);
      at += 5000;
      print(...(cut.ending ?? [stoppedNotice(suite.name, "stopped")]), "error: test run exceeded its time budget");
      print("##[error]Process completed with exit code 1.");
      return lines.join("\n");
    }
    const reds = suite.tests.filter((entry) => entry.red);
    if (reds.length > 0) failed.push(suite.name);
    print(...reds.map((entry) => `(fail) ${entry.name} [${(entry.seconds * 1000).toFixed(2)}ms]`));
    print(...(suite.summary ?? [` ${suite.tests.length - reds.length} pass`, ` ${reds.length} fail`]));
    if (!suite.brokeOff) print(ran(suite.tests.length));
    print(`=== ${suite.name}: ${((at - from) / 1000).toFixed(1)}s`);
  }
  print(`shard ${shard} took ${((at - began) / 60_000).toFixed(1)} min (limit 20 min)`);
  if (failed.length > 0)
    print(`Failed test suites (${failed.length}): ${failed.join(", ")}`, "##[error]Process completed with exit code 1.");
  else if (!ending) print(`All ${suites.length} test suites passed.`);
  print(...(ending ?? []));
  return lines.join("\n");
};

/** Forty tests of 10 s, 20 of them in each suite, and one that usually takes 2 s. */
const usualTests = (from: number, factor = 1): Entry[] =>
  Array.from({ length: 20 }, (_, index) => ({ name: `case ${from + index}`, seconds: 10 * factor }));
const limitNote = "  ^ this test timed out after 5000ms.";
const atLimit: Entry = { name: "waits", seconds: 5, red: { after: [limitNote] } };
const green = (start = "2026-12-30T02:00:00Z", more: Partial<Job> = {}) =>
  jobLog({
    start,
    suites: [
      { name: "@x/a one", tests: [...usualTests(0), { name: "waits", seconds: 2 }] },
      { name: "@x/a two", tests: usualTests(20) },
    ],
    ...more,
  });
/** The same job at a third of the speed: "waits" needs 6 s and has 5 s. */
const slow = (red: Entry = atLimit, more: Partial<Job> = {}) =>
  jobLog({
    suites: [
      { name: "@x/a one", tests: [...usualTests(0, 3), red] },
      { name: "@x/a two", tests: usualTests(20, 3) },
    ],
    ...more,
  });

const judge = (red: string, greens: string[], options: Partial<Pick<Comparison, "commit" | "change">> = {}) =>
  compare({
    commit: head,
    red: parseJobLog(red),
    greens: greens.map((text, index) => ({ label: `run ${index + 1}`, log: parseJobLog(text) })),
    change: { files: ["packages/f/src/x.ts"], graph },
    weights,
    ...options,
  });
const point = (report: ReturnType<typeof compare>, title: string) => {
  const found = report.points.find((entry) => entry.title.includes(title));
  if (!found) throw new Error(`no point "${title}" in\n${formatReport(report)}`);
  return found;
};

describe("a red test on a slow machine", () => {
  test("every point is met when only its own time limit made it red", () => {
    const report = judge(slow(), [green()]);
    expect(report.points.map((entry) => entry.verdict)).toEqual(["met", "met", "met", "met"]);
    expect(report.verdict).toBe("met");
    expect(report.facts.join("\n")).toContain("Slowdown: 3.0 times in the median, 3.0 to 3.0, over the 40 tests");
    const red = point(report, 'Only its time limit made "waits" red').details.join("\n");
    expect(red).toContain(limitNote);
    expect(red).toContain("2.00 s × 3.0 = 6.00 s");
  });

  test("a test that would have fit its limit at this speed is not met", () => {
    const quick = green(undefined, {
      suites: [
        { name: "@x/a one", tests: [...usualTests(0), { name: "waits", seconds: 1.6 }] },
        { name: "@x/a two", tests: usualTests(20) },
      ],
    });
    const report = judge(slow(), [quick]);
    expect(report.verdict).toBe("not met");
    expect(point(report, '"waits"').details.at(-1)).toBe("Even this slow it should have ended within its limit.");
  });

  const closed = "error: evaluate: Target page, context or browser has been closed";
  const late = (message: string) => ["# Unhandled error between tests", "-".repeat(31), message, "-".repeat(31)];
  const others: [string, Entry["red"], string][] = [
    ["an assertion", { before: ["error: expect(received).toBe(expected)", "Expected: 1"] }, "expect(received)"],
    ["a wait of its own that ran out", { before: ["TimeoutError: waitFor: Timeout 2000ms exceeded."] }, "waitFor"],
    ["a closed browser", { before: [closed] }, "has been closed"],
    ["an assertion before the limit", { before: ["error: expect(received).toBe(expected)"], after: [limitNote] }, "expect(received)"],
    ["a browser that crashed before the limit", { before: ["browser disconnected at 24 ms"], after: [limitNote] }, "disconnected"],
    ["a late assertion", { before: ["killed 1 dangling process"], after: [limitNote, ...late("error: expect(received)")] }, "expect("],
    ["a closed browser that Bun did not end", { after: [limitNote, ...late(closed)] }, "has been closed"],
    ["a hook at its limit", { after: ["  ^ a beforeEach/afterEach hook timed out for this test."] }, "hook timed out"],
    ["no reason at all", {}, "did not reach its own time limit"],
  ];
  test.each(others)("%s is not met", (_, red, reason) => {
    const report = judge(slow({ ...atLimit, red }), [green()]);
    expect(report.verdict).toBe("not met");
    const own = point(report, '"waits"');
    expect(own.verdict).toBe("not met");
    expect(own.details.join("\n")).toContain(reason);
  });

  test("the browser that Bun ends at the limit is the same event, not a second error", () => {
    const red = { before: ["killed 1 dangling process"], after: [limitNote, ...late(closed)] };
    const summary = [" 20 pass", " 1 fail", " 1 error"];
    const text = jobLog({
      suites: [
        { name: "@x/a one", tests: [...usualTests(0, 3), { ...atLimit, red }], summary },
        { name: "@x/a two", tests: usualTests(20, 3) },
      ],
    });
    expect(judge(text, [green()]).verdict).toBe("met");
  });

  test("a late error that Bun prints before the result belongs to the test that comes next", () => {
    const killed = ["killed 1 dangling process"];
    const first: Entry = { ...atLimit, red: { before: killed, after: [limitNote] } };
    const second: Entry = {
      ...atLimit,
      name: "waits too",
      red: { before: [...killed, ...late("error: expect(received)")], after: [limitNote] },
    };
    const job = (tests: Entry[], summary: string[]) =>
      jobLog({
        suites: [
          { name: "@x/a one", tests: [...usualTests(0, 3), ...tests], summary },
          { name: "@x/a two", tests: usualTests(20, 3) },
        ],
      });
    const report = judge(job([first, second], [" 20 pass", " 2 fail", " 1 error"]), [green()]);
    expect(point(report, '"waits"').details.join("\n")).not.toContain("another error");
    expect(point(report, '"waits too"').details).toContain("It has another error: error: expect(received)");
    expect(point(report, "Nothing is red beside").verdict).toBe("met");
    expect(report.verdict).toBe("not met");

    // Without a red test behind it, the error belongs to none and still counts.
    const lines = jobLog({ suites: [{ name: "@x/a one", tests: usualTests(0, 3) }] }).split("\n");
    const passed = lines.findIndex((line) => line.includes("(pass) case 1 "));
    const stamp = lines[passed]!.slice(0, 29);
    lines.splice(passed, 0, ...[...killed, ...late("error: expect(received)")].map((line) => `${stamp}${line}`));
    expect(parseJobLog(lines.join("\n")).others.join("\n")).toContain("error: expect(received)");
  });

  test("a test without a usual time, or with a name that is used twice, gives no answer", () => {
    const unknown = judge(slow({ ...atLimit, name: "new" }), [green()]);
    expect(point(unknown, '"new"').verdict).toBe("no answer");
    const twice = green(undefined, {
      suites: [
        { name: "@x/a one", tests: [...usualTests(0), { name: "waits", seconds: 2 }, { name: "waits", seconds: 4 }] },
        { name: "@x/a two", tests: usualTests(20) },
      ],
    });
    expect(point(judge(slow(), [twice]), '"waits"').verdict).toBe("no answer");
  });

  test("a job that was slow only in its second half is not met, and names the quick tests", () => {
    const text = jobLog({
      suites: [
        { name: "@x/a one", tests: [...usualTests(0, 1.1), atLimit] },
        { name: "@x/a two", tests: usualTests(20, 9) },
      ],
    });
    const slowdown = point(judge(text, [green()]), "Every measured test");
    expect(slowdown.verdict).toBe("not met");
    expect(slowdown.details[0]).toBe('"case 0" took only 1.1 times as long: 10.0 s and 11.0 s.');
    expect(slowdown.details).toContain("15 more took less than 3 times as long.");
  });

  test("a stretch of the job without a measured test gives no answer", () => {
    const silent: Entry = { name: "brand new", seconds: 1400 };
    const text = jobLog({
      suites: [
        { name: "@x/a one", tests: [...usualTests(0, 3), silent, atLimit] },
        { name: "@x/a two", tests: usualTests(20, 3) },
      ],
    });
    const slowdown = point(judge(text, [green()]), "Every measured test");
    expect(slowdown.verdict).toBe("no answer");
    expect(slowdown.details.join("\n")).toContain("No measured test ended between");
  });

  test("fewer than 20 tests give no answer", () => {
    const few = (factor: number, waits: Entry, start?: string) =>
      jobLog({ start, suites: [{ name: "@x/a one", tests: [...usualTests(0, factor).slice(0, 19), waits] }] });
    const waits: Entry = { name: "waits", seconds: 0.1 };
    const report = judge(few(3, atLimit), [few(1, waits, "2026-12-30T02:00:00Z")]);
    expect(report.verdict).toBe("no answer");
    expect(point(report, "Every measured test").details[0]).toContain("Only 19 tests can be compared");
  });
});

describe("something red beside the tests", () => {
  const cases: [string, string[]][] = [
    ["an error between two tests", ["# Unhandled error between tests", "-".repeat(31), "error: lost", "-".repeat(31)]],
    ["a crash", ["panic(main thread): Segmentation fault at address 0x0"]],
    ["a suite that a signal ended", ['error: script "test:part:one" was terminated by signal SIGKILL (Forced quit)']],
  ];
  test.each(cases)("%s is not met", (_, lines) => {
    const own = lines.map((line) => line).join("\n");
    const text = slow().replace(/^(.*Z) =+ @x\/a two ===$/m, (line, stamp: string) => `${line}\n${own.replace(/^/gm, `${stamp} `)}`);
    const report = judge(text, [green()]);
    expect(point(report, "Nothing is red beside").verdict).toBe("not met");
    expect(report.verdict).toBe("not met");
  });

  test("a suite that failed without a red test is not met", () => {
    const text = slow().replace("Failed test suites (1): @x/a one", "Failed test suites (2): @x/a one, @x/a two");
    expect(point(judge(text, [green()]), "Nothing is red beside").details).toEqual(["The suite @x/a two failed without a red test."]);
  });

  test("a red test whose name holds a line separator is not lost", () => {
    const name = 'unsafe "\u2028"';
    const text = jobLog({
      suites: [
        { name: "@x/a one", tests: [...usualTests(0, 3), { name, seconds: 1, red: { before: ["error: expect(received)"] } }] },
        { name: "@x/a two", tests: usualTests(20, 3) },
      ],
    });
    expect(point(judge(text, [green()]), name).verdict).toBe("not met");
  });

  test("a second failed step is not met", () => {
    const text = `${slow()}\n2026-12-30T03:30:00.0000000Z ##[error]Process completed with exit code 1.`;
    expect(point(judge(text, [green()]), "Nothing is red beside").verdict).toBe("not met");
  });

  test("a count of failures that the log does not show is not met", () => {
    const text = slow().replace(" 0 fail", " 1 fail");
    expect(point(judge(text, [green()]), "Nothing is red beside").verdict).toBe("not met");
  });
});

describe("the change", () => {
  const reached: [string, string, string | undefined][] = [
    ["the own package", "packages/a/README.md", "is its own package"],
    ["a dependency", "packages/b/src/x.ts", "is a dependency of its package"],
    ["a dependency over two steps", "packages/c/src/x.ts", "is a dependency of packages/b"],
    ["a package that is only read", "packages/d/x.ts", undefined],
    ["a dependency of a package that is only read", "packages/e/x.ts", undefined],
    ["a file outside every package", "bun.lock", "outside every package"],
    ["a package that only a dependency reads", "packages/f/src/x.ts", undefined],
    ["a release entry", ".changeset/quiet-cat.md", undefined],
    ["the plan of the shards", "scripts/test-weights.json", undefined],
  ];
  test.each(reached)("%s", (_, file, reason) => {
    const how = reachedBy("@x/a one", [file], graph);
    if (reason === undefined) expect(how).toBeUndefined();
    else expect(how).toContain(reason);
    const report = judge(slow(), [green()], { change: { files: [file], graph } });
    expect(report.verdict).toBe(reason === undefined ? "met" : "not met");
  });

  const reads = "packages/a reads packages/d without declaring it";
  /** The way is only an example, so the question is about every way. */
  const note = (dir: string, way: string, who = "the red or stopped test") =>
    `${dir} is changed, and tests of packages/a can use it${way}. Look whether ${who} imports, reads or starts anything of ${dir}, no matter how: directly, through any other package, or through a helper in scripts/.`;
  const loose: Graph = new Map([...graph, ["packages/g", pack("@x/g")]]);
  const noted: [string, string, string][] = [
    ["a package that is only read", "packages/d", `, for example because ${reads}`],
    // As in the repository: tests of packages/ssr load packages/ui without declaring it, and that uses packages/stdlib.
    ["a dependency of a package that is only read", "packages/e", `, for example because ${reads}, and packages/d depends on packages/e`],
    [
      "a package that only a dependency reads",
      "packages/f",
      ", for example because packages/a depends on packages/b, and packages/b reads packages/f without declaring it",
    ],
    // As in the repository: a helper in scripts/fixtures starts a program of apps/cloud/services/runner, and the graph does not know it.
    ["a package to which the graph knows no way", "packages/g", ""],
  ];
  test.each(noted)("%s decides nothing, and the person is asked about every way to it", (_, dir, way) => {
    const question = note(dir, way);
    const files = [`${dir}/x.ts`, `${dir}/y.ts`];
    expect(openNotes(["@x/a one", "@x/a two"], files, loose, "the red or stopped test")).toEqual([question]);
    const report = judge(slow(), [green()], { change: { files, graph: loose } });
    const reach = point(report, "The change touches neither");
    expect(reach.verdict).toBe("met");
    expect(reach.notes).toEqual([question]);
    expect(formatReport(report)).toContain(`\n  - Note: ${question}\n`);
  });

  test("packages that use each other in a circle end the way, and what is declared gives no note", () => {
    const circle: Graph = new Map([
      ["packages/a", pack("@x/a", ["packages/b"], ["packages/b", "packages/d"])],
      ["packages/b", pack("@x/b", ["packages/a"])],
      ["packages/d", pack("@x/d", ["packages/e"], ["packages/a", "packages/b"])],
      ["packages/e", pack("@x/e", ["packages/d"], ["packages/g"])],
      ["packages/g", pack("@x/g", [], ["packages/d"])],
    ]);
    const all = [...circle.keys()].map((dir) => `${dir}/x.ts`);
    const toD = `, for example because ${reads}`;
    const toE = `${toD}, and packages/d depends on packages/e`;
    expect(openNotes(["@x/a one"], all, circle, "the red or stopped test")).toEqual([
      note("packages/d", toD),
      note("packages/e", toE),
      note("packages/g", `${toE}, and packages/e reads packages/g without declaring it`),
    ]);
    expect(reachedBy("@x/a one", ["packages/g/x.ts", "packages/b/x.ts"], circle)).toContain("packages/b is a dependency of its package");
  });

  const lastLine = (files: string[]) =>
    formatReport(judge(slow(), [green()], { change: { files, graph } }))
      .split("\n")
      .at(-1);
  test("the last line says that the job does not start before every note is answered", () => {
    const condition = "The job does not start again before each one is answered in the comment in #6685, beside the proof.";
    expect(lastLine(["packages/d/x.ts"])).toStartWith(`**Every point is met, but 1 note is open.** ${condition}`);
    expect(lastLine(["packages/d/x.ts", "packages/e/x.ts"])).toStartWith(`**Every point is met, but 2 notes are open.** ${condition}`);
  });

  test("the last line names no note when none is open", () => {
    expect(lastLine([".changeset/quiet-cat.md"])).toStartWith("**Every point is met.** The proof belongs into #6685 before");
    expect(lastLine(["packages/b/x.ts", "packages/d/x.ts"])).toStartWith("**Not met:** 1 of ");
  });

  test("a suite of the workspace root can read every file", () => {
    expect(reachedBy("workspace root scripts", [".changeset/quiet-cat.md"], graph)).toContain("belongs to no package");
  });

  test("a change that is not known gives no answer", () => {
    expect(judge(slow(), [green()], { change: "The commit cannot be read." }).verdict).toBe("no answer");
  });

  test("the log names what the change is measured against, also in the merge queue", () => {
    expect(parseJobLog(slow())).toMatchObject({ head, base, tested });
    const queue = [`[command]/usr/bin/git fetch origin +${tested}:refs/remotes/origin/gh-readonly-queue/line/x/pr-7-${base}`];
    expect(parseJobLog(slow(atLimit, { checkout: queue }))).toMatchObject({ base, tested });
  });
});

describe("logs that cannot be used", () => {
  const unusable: [string, () => ReturnType<typeof judge>, string][] = [
    ["a red log that is cut off", () => judge(slow().split("\n").slice(0, 30).join("\n"), [green()]), "cut off"],
    ["a red log of another commit", () => judge(slow(), [green()], { commit: "d".repeat(40) }), "another commit"],
    [
      "a red log without a commit",
      () => judge(slow(atLimit, { checkout: ["HEAD is now somewhere"] }), [green()]),
      "does not name its commit",
    ],
    ["a red log without times", () => judge(slow().replace(/ \[[\d.]+ms\]/g, ""), [green()]), "no times"],
    ["a green log instead of the red one", () => judge(green(), [green()]), "nothing to compare"],
  ];
  test.each(unusable)("%s gives no answer", (_, run, reason) => {
    const report = run();
    expect(report.verdict).toBe("no answer");
    expect(formatReport(report)).toContain(reason);
  });

  const left: [string, string, string][] = [
    ["of another day", green("2026-12-29T02:00:00Z"), "another day, 2026-12-29"],
    ["of another cut", green(undefined, { shard: "4/10" }), "cut in another way"],
    ["of another part", green(undefined, { shard: "5/9" }), "cut in another way"],
    ["that is cut off", green().split("\n").slice(0, -1).join("\n"), "not green, or its log is cut off"],
    ["that is red", slow(), "not green"],
  ];
  test.each(left)("a green run %s does not count", (_, text, reason) => {
    const report = judge(slow(), [text]);
    expect(report.verdict).toBe("no answer");
    expect(report.facts[0]).toContain(reason);
  });
});

describe("a job that reached its limit", () => {
  // Four times slower: the first suite takes 800 s, and the second is cut after nine tests, 360 s.
  const cutJob = (after = 40, ending?: string[]) =>
    jobLog({
      suites: [
        { name: "@x/a one", tests: usualTests(0, 4) },
        { name: "@x/a two", tests: usualTests(20, 4).slice(0, 9) },
      ],
      cut: { after, ending },
    });
  const usual = (start: string, shard?: string) =>
    jobLog({
      start,
      shard,
      suites: [
        { name: "@x/a one", tests: usualTests(0) },
        { name: "@x/a two", tests: usualTests(20) },
      ],
    });
  const greens = [usual("2026-12-30T01:00:00Z"), usual("2026-12-30T02:00:00Z")];
  const lostTitle = "Without the lost time";

  test("two green runs show the lost time, and the stopped test is no red one", () => {
    const report = judge(cutJob(30), greens);
    expect(report.verdict).toBe("met");
    const details = point(report, lostTitle).details.join("\n");
    expect(details).toContain("@x/a one, the whole suite: 800 s, usually 200 s, lost 600 s.");
    expect(details).toContain("@x/a two, its 9 tests that passed in both: 360 s, usually 90 s, lost 270 s.");
    expect(details).toContain("The usual job takes 6.7 min, the median of 2 green runs of the day.");
    expect(details).toContain("With the lost 14.5 min the usual job takes 21.2 min, more than 20 min.");
    expect(point(report, "The test that was stopped").details[0]).toContain(
      'it was "case 29". It had run for 35.0 s; usually it is done after 10.0 s.',
    );
  });

  test("one green run is not enough, and neither is the same run twice", () => {
    expect(point(judge(cutJob(30), greens.slice(0, 1)), lostTitle).verdict).toBe("no answer");
    expect(point(judge(cutJob(30), [greens[0]!, greens[0]!]), lostTitle).verdict).toBe("no answer");
  });

  test("the weights count when a green run of the day shows a new cut", () => {
    const report = judge(cutJob(60), [greens[0]!, usual("2026-12-30T02:00:00Z", "4/10")]);
    const lost = point(report, lostTitle);
    expect(lost.verdict).toBe("met");
    expect(lost.details[0]).toContain("by the weights in scripts/test-weights.json: run 2 shows");
    expect(lost.details).toContain("@x/a one, the whole suite, by its weight: 800 s, usually 200 s, lost 600 s.");
  });

  test("a run of only some workspaces shows no new cut, so the weights do not count", () => {
    // Lines of https://github.com/k2b-dev/cloud/actions/runs/53105803076/job/164448830080, most results left out and the summaries counted again.
    const workspaces = '"apps/cloud/docs apps/cloud/services/notebooks packages/editor"';
    const part = `
2027-01-01T07:18:15.6071749Z HEAD is now at b7ac2485 Merge dbfc46ac1b28e43ad225e19a186e00993a5ad633 into ae4ae20d34559dd9413ec4b9cd888c015557807f
2027-01-01T07:18:35.0377874Z $ bun --no-env-file scripts/run-tests.ts --shard "1/7" --workspaces ${workspaces} --max-minutes "20"
2027-01-01T07:18:35.1015768Z shard 1/7: 2 suites, about 12.4 min by scripts/test-weights.json
2027-01-01T07:18:35.1016552Z === @k2b/cloud-app-notebooks note-change ===
2027-01-01T07:18:35.1072208Z bun test v1.4.4 (38afee6c8)
2027-01-01T07:18:35.1108251Z ##[group]src/frontend/[id]/_components/editor/note-change.browser.test.ts:
2027-01-01T07:18:53.6839304Z (pass) one picture replaces the other, whatever the notes hold (1440px) [9899.79ms]
2027-01-01T07:19:02.3776441Z (pass) one picture replaces the other, whatever the notes hold (390px) [8693.97ms]
2027-01-01T07:28:50.5381129Z  2 pass
2027-01-01T07:28:50.5383572Z  0 fail
2027-01-01T07:28:50.5385851Z Ran 2 tests across 2 files. [615.43s]
2027-01-01T07:28:50.5968325Z === @k2b/cloud-app-notebooks note-change: 615.5s
2027-01-01T07:28:50.5968951Z === workspace root scripts ===
2027-01-01T07:28:50.5983458Z bun test v1.4.4 (38afee6c8)
2027-01-01T07:30:56.8259997Z  0 fail
2027-01-01T07:30:56.8260439Z Ran 0 tests across 224 files. [126.23s]
2027-01-01T07:30:56.9389111Z === workspace root scripts: 126.3s
2027-01-01T07:30:56.9390902Z shard 1/7 took 12.4 min (limit 20 min)
2027-01-01T07:30:56.9391725Z All 2 test suites passed.`.trim();
    expect(parseJobLog(part)).toMatchObject({ green: true, others: [], shard: { index: 1, total: 7 }, minutes: 12.4 });
    const red = (job: Partial<Job>) =>
      jobLog({
        start: "2027-01-01T03:00:00Z",
        suites: [
          { name: "@x/a one", tests: usualTests(0, 4) },
          { name: "@x/a two", tests: usualTests(20, 4).slice(0, 9) },
        ],
        cut: { after: 60 },
        ...job,
      });
    // Another part of the same workspaces, and a part of everything.
    for (const job of [{ shard: "1/8", workspaces }, { shard: "1/8" }]) {
      const lost = point(judge(red(job), [part]), lostTitle);
      expect(lost.verdict).toBe("no answer");
      expect(lost.details[0]).toContain("The job has no usual time.");
    }
  });

  test("a suite that the change can reach does not count", () => {
    const report = judge(cutJob(30), greens, { change: { files: ["packages/c/src/x.ts"], graph } });
    const lost = point(report, lostTitle);
    expect(lost.verdict).toBe("not met");
    expect(lost.details.join("\n")).toContain("@x/a one: not counted.");
    expect(lost.details.at(-1)).toContain("With the lost 0.0 min");
  });

  test("a suite that only reads a changed package counts, with a note", () => {
    const report = judge(cutJob(30), greens, { change: { files: ["packages/d/src/x.ts"], graph } });
    expect(report.verdict).toBe("met");
    expect(point(report, lostTitle).notes).toEqual([
      "packages/d is changed, and tests of packages/a can use it, for example because packages/a reads packages/d without declaring it. Look whether a slow test in the lost time imports, reads or starts anything of packages/d, no matter how: directly, through any other package, or through a helper in scripts/.",
    ]);
    // The same package is asked about for the stopped test and for the lost time.
    expect(formatReport(report).split("\n").at(-1)).toStartWith("**Every point is met, but 2 notes are open.**");
  });

  test("too little lost time is not met", () => {
    const text = jobLog({
      suites: [
        { name: "@x/a one", tests: usualTests(0, 1.2) },
        { name: "@x/a two", tests: usualTests(20, 1.2) },
      ],
      cut: { after: 1 },
    });
    expect(point(judge(text, greens), lostTitle).verdict).toBe("not met");
  });

  // The machine is the reason only when the whole job was slow, also when nothing is red.
  const small: Entry = { name: "small", seconds: 0.2 };
  const wait: Entry = { name: "one step", seconds: 5 };
  const alone: [string, Entry[], Entry[], number, Entry[]][] = [
    ["only the second suite was slow", usualTests(0), usualTests(20, 10).slice(0, 9), 50, []],
    ["only the first suite was slow", usualTests(0, 5), usualTests(20).slice(0, 19), 5, []],
    ["one test hung on a machine at normal speed", [...usualTests(0), { ...wait, seconds: 850 }], usualTests(20).slice(0, 14), 5, [wait]],
    ["one test hung on a slow machine", [...usualTests(0, 3), { ...wait, seconds: 500 }], usualTests(20, 3).slice(0, 3), 20, [wait]],
    ["the stopped test hung, and one small test was 30 times slower", [...usualTests(0, 5), { ...small, seconds: 6 }], [], 285, [small]],
  ];
  test.each(alone)("%s: not met", (_, one, two, after, more) => {
    const suites = (first: Entry[], second: Entry[]) => [
      { name: "@x/a one", tests: first },
      { name: "@x/a two", tests: second },
    ];
    const runs = ["2026-12-30T01:00:00Z", "2026-12-30T02:00:00Z"].map((start) =>
      jobLog({ start, suites: suites([...usualTests(0), ...more], usualTests(20)) }),
    );
    expect(judge(jobLog({ suites: suites(one, two), cut: { after } }), runs).verdict).toBe("not met");
  });

  // The stopped test has no result: it may hang, or it had failed and was still cleaning up.
  const reachable: [string, string][] = [
    ["its own package", "@x/c"],
    ["a dependency of its package", "@x/b"],
  ];
  test.each(reachable)("a stopped test that the change can reach is not met: %s", (_, name) => {
    const many = (count: number, prefix: string, seconds: number): Entry[] =>
      Array.from({ length: count }, (_, index) => ({ name: `${prefix} ${index}`, seconds }));
    const runs = ["2026-12-30T01:00:00Z", "2026-12-30T02:00:00Z"].map((start) =>
      jobLog({
        start,
        suites: [
          { name: "@x/f", tests: many(40, "first", 5) },
          { name, tests: many(80, "second", 5) },
        ],
      }),
    );
    const text = jobLog({
      suites: [
        { name: "@x/f", tests: many(40, "first", 22) },
        { name, tests: many(14, "second", 22) },
      ],
      cut: { after: 12 },
    });
    const free = judge(text, runs, { change: { files: ["packages/e/src/x.ts"], graph } });
    expect(free.verdict).toBe("met");
    const report = judge(text, runs, { change: { files: ["packages/c/src/x.ts"], graph } });
    expect(report.verdict).toBe("not met");
    expect(point(report, "The change touches neither").verdict).toBe("not met");
  });

  test("a red or stopped test of a suite without a package gives no answer", () => {
    const renamed = (text: string) => text.replaceAll("@x/a two", "workspace root scripts").replaceAll("@x/a one", "@x/f");
    const change = { files: ["packages/e/src/x.ts"], graph };
    const stoppedThere = judge(renamed(cutJob(30)), greens.map(renamed), { change });
    expect(point(stoppedThere, "The change touches neither").verdict).toBe("no answer");
    const waits = (red: Entry, factor: number, start?: string) =>
      jobLog({
        start,
        suites: [
          { name: "@x/f", tests: usualTests(0, factor) },
          { name: "workspace root scripts", tests: [...usualTests(20, factor), red] },
        ],
      });
    const redThere = judge(waits(atLimit, 3), [waits({ name: "waits", seconds: 2 }, 1, "2026-12-30T02:00:00Z")], { change });
    expect(point(redThere, "The change touches neither").verdict).toBe("no answer");
    expect(redThere.verdict).toBe("no answer");
  });

  test("a green run that ran other files in a suite does not count there", () => {
    const moved = Array.from({ length: 80 }, (_, index) => ({ name: `moved ${index}`, seconds: 10, file: "src/y.test.ts" }));
    const text = jobLog({
      suites: [
        { name: "@x/a one", tests: [...usualTests(0), ...moved] },
        { name: "@x/a two", tests: usualTests(20).slice(0, 19) },
      ],
      cut: { after: 5 },
    });
    const report = judge(text, greens);
    expect(report.verdict).toBe("not met");
    expect(report.facts).toContain("Left out run 1 for @x/a one: it ran other test files there.");
    expect(point(report, lostTitle).details.join("\n")).not.toContain("lost 800 s");
  });

  test("the weight counts for a suite whose part names other files, and nobody knows which test was stopped", () => {
    const text = cutJob(60)
      .replace("=== @x/a two ===", "=== @x/a two ===#")
      .replace(/#\n(.*Z) \$ .*/, "\n$1 $ bun test src/x.test.ts src/y.test.ts");
    const report = judge(text, greens);
    expect(report.verdict).toBe("no answer");
    expect(point(report, "The test that was stopped").verdict).toBe("no answer");
    const lost = point(report, lostTitle);
    expect(lost.verdict).toBe("met");
    expect(lost.details).toContain("@x/a one, the whole suite: 800 s, usually 200 s, lost 600 s.");
    expect(lost.details).toContain("@x/a two, until it was cut, by its weight: 420 s, usually 200 s, lost 220 s.");
  });

  const stopped: [string, string, Verdict][] = [
    ["a test that ran longer than the machine explains", cutJob(60), "not met"],
    ["a log that does not say what was stopped", cutJob(30, []), "no answer"],
    [
      "a stopped test that had printed an error",
      cutJob(30, ["error: expect(received).toBe(expected)", stoppedNotice("@x/a two", "stopped")]),
      "not met",
    ],
  ];
  test.each(stopped)("%s: %#", (_, text, verdict) => {
    expect(point(judge(text, greens), "The test that was stopped").verdict).toBe(verdict);
  });

  // The last test process of a stopped suite has no summary, so nothing counts its results.
  describe("a stopped suite with a line that can be a result", () => {
    const understood = "Every line of the stopped suite";
    const assertion = ["error: expect(received).toBe(expected)", "      at <anonymous> (/made-up/src/x.test.ts:5:12)"];
    /** Puts other lines in place of the result of "case 24", or of more lines from there on. */
    const change24 = (text: string, lines: string[], count = 1) => {
      const all = text.split("\n");
      const at = all.findIndex((line) => line.includes("(pass) case 24 "));
      const stamp = all[at]!.slice(0, 29);
      all.splice(at, count, ...lines.map((line) => `${stamp}${line}`));
      return all.join("\n");
    };
    const result = (name: string, status = "pass", ms = 40_000) => `(${status}) ${name} [${ms}.00ms]`;
    const forms: [string, string[], number, Verdict][] = [
      ["as it was", [result("case 24")], 1, "met"],
      ["a failure behind other text", [...assertion, `cleaned up${result("case 24", "fail")}`], 1, "not met"],
      ["an assertion without a result", assertion, 1, "not met"],
      ["an assertion of a test whose name for the error says nothing", ["Lost: no row", assertion[1]!, result("case 24")], 1, "not met"],
      ["an assertion before a test that is skipped", [...assertion, "(skip) case 24b", result("case 24")], 1, "not met"],
      ["a passed test behind other text", [`done${result("case 24")}`], 1, "not met"],
      ["a skipped test behind other text", ["done(skip) case 24b", result("case 24")], 1, "not met"],
      ["a result that is missing", [], 1, "no answer"],
      ["a result that stands there twice", [result("case 24"), result("case 24")], 1, "no answer"],
      ["two results in another order", [result("case 25"), result("case 24")], 2, "no answer"],
    ];
    test.each(forms)("%s", (_, lines, count, verdict) => {
      const report = judge(change24(cutJob(30), lines, count), greens);
      expect(point(report, understood).verdict).toBe(verdict);
      expect(report.verdict).toBe(verdict);
    });

    test("an error that a green run prints at the same place is no failure, but a second one is", () => {
      const printed = [assertion[0]!, result("case 24")];
      const runs = [greens[0]!, change24(greens[1]!, [assertion[0]!, result("case 24", "pass", 10_000)])];
      expect(judge(change24(cutJob(30), printed), runs).verdict).toBe("met");
      expect(judge(change24(cutJob(30), [assertion[0]!, ...printed]), runs).verdict).toBe("not met");
      const later = change24(cutJob(30), [result("case 24"), assertion[0]!, result("case 25")], 2);
      expect(point(judge(later, runs), understood).details).toEqual([`An error belongs to no red test: ${assertion[0]}`]);
    });

    test("names the first result that differs, and each green run has to agree", () => {
      const other = greens[1]!.replace("(pass) case 24 ", "(pass) new case ");
      const differs = point(judge(cutJob(30), [greens[0]!, other]), understood);
      expect(differs.verdict).toBe("no answer");
      expect(differs.details).toEqual([
        'Result 5 of the suite is "case 24", but "new case" in run 2. A result may be missing, stand there twice, or come in another order.',
      ]);
    });
  });

  test("a suite that crashed after its time was up is not stopped", () => {
    const report = judge(cutJob(30, [stoppedNotice("@x/a two", 134)]), greens);
    expect(report.verdict).toBe("not met");
    expect(point(report, "Nothing is red beside").details).toContain(
      `The suite @x/a two broke off: 1 test processes started and 0 printed a summary, so results are missing.`,
    );
  });

  test("a suite that was crashing when it was stopped is not stopped", () => {
    const line = stoppedNotice("@x/a two", "crashing");
    const report = judge(cutJob(30, [line]), greens);
    expect(report.verdict).toBe("not met");
    expect(point(report, "Nothing is red beside").details[0]).toEndWith(line);
  });

  // The running test ends the whole process: it has no result, and the tests behind it never run.
  describe("a suite that breaks off", () => {
    const waits: Entry = { name: "waits", seconds: 2 };
    const suites = (factor: number, first: Entry, count = 20) => [
      { name: "@x/a one", tests: usualTests(0, factor) },
      { name: "@x/a two", tests: [first, ...usualTests(20, factor).slice(0, count)] },
    ];
    const runs = ["2026-12-30T01:00:00Z", "2026-12-30T02:00:00Z"].map((start) => jobLog({ start, suites: suites(1, waits) }));
    const cutWith = (...ending: string[]) => jobLog({ suites: suites(4, atLimit, 9), cut: { after: 30, ending } });
    const others = (text: string) => point(judge(text, runs), "Nothing is red beside");
    const none = "1 test processes started and 0 printed a summary, so results are missing.";

    const forms: [string, string[]][] = [
      ["exit code 1", [stoppedNotice("@x/a two", 1)]],
      ["exit code 1 below bun run", ['error: script "test:part:two" exited with code 1', stoppedNotice("@x/a two", 1)]],
      ["exit code 0", [stoppedNotice("@x/a two", 0)]],
    ];
    test.each(forms)("after its time was up, with %s, is not met beside a test at its own limit", (_, ending) => {
      const report = judge(cutWith(...ending), runs);
      expect(report.verdict).toBe("not met");
      expect(point(report, '"waits"').verdict).toBe("met");
      expect(others(cutWith(...ending)).details).toEqual([`The suite @x/a two broke off: ${none}`]);
    });

    test("is told apart from one that ends by itself after its time was up, and from one that is stopped", () => {
      expect(judge(cutWith(" 9 pass", " 1 fail", ran(10), stoppedNotice("@x/a two", 1)), runs).verdict).toBe("met");
      expect(judge(cutWith(stoppedNotice("@x/a two", "stopped")), runs).verdict).toBe("met");
    });

    const summaries: [string, string[], string][] = [
      [
        "a failure that the log does not show",
        [" 8 pass", " 2 fail", ran(10), stoppedNotice("@x/a two", 1)],
        "The suite @x/a two counts 8 passed and 2 failed of 10 tests, but the log holds 9 passed and 1 failed.",
      ],
      [
        "more tests than it counts",
        [" 9 pass", " 1 fail", ran(11), stoppedNotice("@x/a two", 1)],
        "The suite @x/a two counts 9 passed and 1 failed of 11 tests, but the log holds 9 passed and 1 failed.",
      ],
      [
        "a failure, and exit code 0",
        [" 9 pass", " 1 fail", ran(10), stoppedNotice("@x/a two", 0)],
        "The suite @x/a two passed, but its summary counts failures.",
      ],
    ];
    test.each(summaries)("and prints a summary with %s is not met", (_, ending, reason) => {
      expect(others(cutWith(...ending)).details).toEqual([reason]);
    });

    test("without a line about its end is not met", () => {
      const text = slow().replace(/^.*=== @x\/a one: .*\n/m, "");
      expect(point(judge(text, [green()]), "Nothing is red beside").details).toEqual([
        "The log does not show how the suite @x/a one ended.",
      ]);
    });

    test("before the time was up, with exit code 0 and nothing red in it, is not met", () => {
      const [one, two] = suites(3, atLimit);
      const text = jobLog({ suites: [{ ...one!, summary: [], brokeOff: true }, two!] });
      expect(others(text).details).toEqual([`The suite @x/a one broke off: ${none}`]);
    });

    test("in its first process is not met, also when the runner stops a later one", () => {
      const text = cutWith("bun test v1.4.4 (38afee6c8)", stoppedNotice("@x/a two", "stopped"));
      expect(others(text).details[0]).toContain("2 test processes started and 0 printed a summary");
    });

    test("makes a green run useless, because its usual time is too short", () => {
      const [one, two] = suites(1, waits);
      const short = jobLog({ start: "2026-12-30T02:00:00Z", suites: [{ ...one!, summary: [], brokeOff: true }, two!] });
      const report = judge(cutWith(stoppedNotice("@x/a two", "stopped")), [runs[0]!, short]);
      expect(report.facts[0]).toBe(`Left out run 2: something in it is red or missing: The suite @x/a one broke off: ${none}.`);
      expect(point(report, lostTitle).verdict).toBe("no answer");
    });
  });

  test("a test that failed before the end stays red", () => {
    const late = ["error: expect(received).toBe(expected)", "(fail) case 29 [31000.00ms]", stoppedNotice("@x/a two", "stopped")];
    const report = judge(cutJob(30, late), greens);
    expect(point(report, '"case 29"').verdict).toBe("not met");
  });

  test("the weights still read what a stopped suite ran", () => {
    expect(parseCutSuites(cutJob(30)).get("@x/a two")).toBe(390);
  });
});
