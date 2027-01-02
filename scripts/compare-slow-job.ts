/**
 * Compares the log of a red test job with green runs of the same job and says whether only the machine was too slow.
 *
 *   bun scripts/compare-slow-job.ts --commit <sha> --red <log> --green <log> [<log>...]
 *
 * It prints each point of "When a job may be started again" (contributing/testing-ci.md) with its numbers, for the
 * comment in #6685. A person decides: nothing is started and nothing is written on GitHub.
 *
 * A point that the logs do not show is not met. A test that found a real fault must never come out as met, so every
 * doubt ends as "not met" or "no answer". There is one exception: a changed package that the package of a suite does not
 * declare. A test can use it all the same, and the log does not show which one does. So the point stays "met" with a
 * `Note`, and the job does not start before a person has answered it.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { median, stoppedNotice, type TestWeights } from "./run-tests";
import { readJobLog } from "./test-weights";
import { workspaceRoot } from "./workspace";
import { workspaceGraph } from "./workspace-graph";

/** Shorter tests measure the timer and the garbage collector more than the machine. */
const measuredMs = 200;
/** The machine has to be at least this many times slower in every measured test. */
const leastSlowdown = 3;
/** With 20 tests the true median lies between the 6th and the 15th value in 95 of 100 cases; with fewer, chance decides. */
const leastTests = 20;
/** A stopped test that had run for less than this shows nothing. */
const stoppedNoiseMs = 1_000;

type Result = { suite: string; file: string; name: string; status: "pass" | "fail"; ms: number; at: number };
/** A red test with its own time limit, if it reached that, and every other error that belongs to it. */
type RedTest = Result & { line: string; limit?: { ms: number; line: string }; errors: string[]; browserKilled: boolean };
type Suite = {
  name: string;
  at: number;
  seconds?: number;
  /** The first command that the suite printed, which names the files of a part, and the test files that it ran, in order. */
  command?: string;
  files: string[];
  /** What the summaries of its test processes count, and the sum of their "Ran … tests". */
  passes: number;
  fails: number;
  others: number;
  ran: number;
  errors: number;
  followUps: number;
  /** Test processes that started, and those that printed their summary. One that breaks off prints none. */
  started: number;
  finished: number;
  /** A summary did not count what the log holds up to there. */
  mismatch?: string;
  /** Errors that Bun printed before the result of a test that is not red, and results behind other text on their line. */
  strays: Stray[];
  hidden: string[];
};
/** An error that belongs to no red test. A test can print one on purpose; then a green run has it at the same place. */
type Stray = { line: string; before: string };

export type JobLog = {
  /** The commit that the job checked out, and for a pull request its head. */
  tested?: string;
  head?: string;
  /** What the change is measured against: the base of the pull request or of the entry in the merge queue. */
  base?: string;
  /** The arguments of the runner without the shard, and the shard. */
  selection?: string;
  shard?: { index: number; total: number };
  planned?: { suites: number; minutes: number };
  limitMinutes?: number;
  minutes?: number;
  suites: Suite[];
  results: Result[];
  red: RedTest[];
  /** The time budget ran out: during which suite, when, when the runner stopped it, and what the stopped test had printed. */
  budget?: { suite: string; at: number; stoppedAt?: number; doubts: string[]; endedItself: boolean };
  /** Red things that belong to no test: a crash, a suite that failed without a red test, another failed step. */
  others: string[];
  green: boolean;
  complete: boolean;
};

/** With the flag `s`, because the name of a test can hold U+2028 or U+2029, which a dot alone does not match. */
const resultLine = /^\((pass|fail|skip|todo)\) (.+?)(?: \[([\d.]+)ms\])?$/s;
const errorHead = /^(?:[\w.]*(?:Error|Exception)|error|panic)\b/;
/** Deliberately wide: a harmless line that matches only costs a second start. */
const suspicious = /\berror\b|\w+Error\b|exception|panic|crash|has been closed|disconnect|\bsignal\b|abort/i;
/** Bun prints the stack below an error, also when the name of the error says nothing. */
const stackLine = /^\s+at .+:\d+:\d+\)?$/;
const printedError = (line: string) => errorHead.test(line) || stackLine.test(line);
/** A result behind text that a test or its program wrote without a line break. */
const hiddenResult = /.\((?:pass|fail|skip|todo)\) /s;
const crash = /^panic\b|Bun has crashed|Segmentation fault|core dumped|terminated by signal/i;

/** What the runner does before the first suite. It prints the same kind of heading, but runs no tests. */
const preparations = ["integration NATS housekeeping", "integration database bootstrap", "browser warm-up"];

/** Whether the summaries of a suite count other results than the log holds so far. */
const miscount = (job: JobLog, suite: Suite): string | undefined => {
  const results = job.results.filter((result) => result.suite === suite.name);
  const failed = results.filter((result) => result.status === "fail").length;
  const passed = results.length - failed;
  if (suite.passes === passed && suite.fails === failed && suite.ran === passed + failed + suite.others) return undefined;
  return `The suite ${suite.name} counts ${suite.passes} passed and ${suite.fails} failed of ${suite.ran} tests, but the log holds ${passed} passed and ${failed} failed.`;
};

/**
 * Why a suite did not end in one of the two ways that a comparison can rely on, or `undefined` when it did:
 *
 * - It ended by itself, before or after its time was up. Each of its test processes printed a summary, the summaries count
 *   what the log holds, and they explain the exit code.
 * - The runner stopped it and said so. Then one test process at most has no summary, and `compare` asks a green run instead.
 *
 * Every other end may hide a failure: a test that ends its process has no result, and the tests behind it never run.
 */
const unknownEnd = (job: JobLog, suite: Suite, failedSuites: ReadonlySet<string>): string | undefined => {
  if (preparations.includes(suite.name)) return undefined;
  const budget = job.budget?.suite === suite.name ? job.budget : undefined;
  const open = suite.started - suite.finished;
  const brokeOff = `The suite ${suite.name} broke off: ${suite.started} test processes started and ${suite.finished} printed a summary, so results are missing.`;
  if (budget?.stoppedAt !== undefined) return open === 0 || open === 1 ? suite.mismatch : brokeOff;
  // The point about the stopped test has no answer then: the runner did not say what became of this suite.
  if (budget && !budget.endedItself) return undefined;
  if (!budget && suite.seconds === undefined) return `The log does not show how the suite ${suite.name} ended.`;
  if (open !== 0 || suite.finished === 0) return brokeOff;
  const wrong = suite.mismatch ?? miscount(job, suite);
  if (wrong) return wrong;
  const red = suite.fails + suite.errors > 0;
  if (failedSuites.has(suite.name) && !red) return `The suite ${suite.name} failed without a red test.`;
  // A runner that reached its limit without saying what became of the suite did not name the failed ones either.
  const named = !job.budget || job.budget.endedItself || job.budget.stoppedAt !== undefined;
  if (named && red && !failedSuites.has(suite.name)) return `The suite ${suite.name} passed, but its summary counts failures.`;
  return undefined;
};

/** Reads what GitHub logged for one job of `scripts/run-tests.ts`. */
export const parseJobLog = (text: string): JobLog => {
  const job: JobLog = { suites: [], results: [], red: [], others: [], green: false, complete: false };
  // Lines without a time continue an annotation, which repeats what the test already printed.
  const lines = text.split(/\r?\n/).flatMap((raw) => {
    const match = /^\uFEFF?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) ?(.*)$/s.exec(raw);
    return match ? [{ at: Date.parse(match[1]!), text: match[2]!.replace(/\u001B\[[0-9;]*m/g, ""), raw }] : [];
  });
  let running = false;
  let ended = false;
  let file = "";
  /** Suspicious lines since the last result: they belong to the test that comes next. */
  let doubts: string[] = [];
  let browserKilled = false;
  /** Late errors that Bun printed before the result of their own test. */
  let early: { raw: string; message: string }[] = [];
  /** No red test followed, so these errors belong to none. */
  const dropEarly = () => {
    job.others.push(...early.map((error) => `${error.raw}: ${error.message}`));
    early = [];
  };
  let last: RedTest | undefined;
  const failedSuites = new Set<string>();
  const seen = new Set<string>();

  for (let index = 0; index < lines.length; index += 1) {
    const { at, text: line, raw } = lines[index]!;
    const suite = job.suites.at(-1);

    const fetched = /\bfetch .*\+([0-9a-f]{40}):refs\/remotes\/(\S+)/.exec(line);
    if (fetched && !running) {
      job.tested = fetched[1];
      // The name of a queue entry ends with the commit that it was built on.
      job.base = /gh-readonly-queue\/.+\/pr-\d+-([0-9a-f]{40})/.exec(fetched[2]!)?.[1];
      continue;
    }
    const merged = /^HEAD is now at [0-9a-f]+ Merge ([0-9a-f]{40}) into ([0-9a-f]{40})/.exec(line);
    if (merged && !running) {
      job.head = merged[1];
      job.base = merged[2];
      continue;
    }
    const exit = /^##\[error\]Process completed with exit code (\d+)/.exec(line);
    if (exit) {
      if (running && !ended) {
        ended = true;
        continue;
      }
      job.others.push(raw);
      continue;
    }
    const command = /^\$ bun --no-env-file scripts\/run-tests\.ts (.+)$/.exec(line);
    if (command && !running) {
      running = true;
      const args = command[1]!.replaceAll('"', "");
      const shard = /--shard (\d+)\/(\d+)/.exec(args);
      if (shard) job.shard = { index: Number(shard[1]), total: Number(shard[2]) };
      job.selection = args.replace(/\s*--shard \S+/, "").trim();
      const limit = /--max-minutes (\d+(?:\.\d+)?)/.exec(args);
      if (limit) job.limitMinutes = Number(limit[1]);
      continue;
    }
    if (!running || ended) continue;

    const plan = /^shard \d+\/\d+: (\d+) suites, about ([\d.]+) min/.exec(line);
    if (plan) job.planned = { suites: Number(plan[1]), minutes: Number(plan[2]) };
    const took = /^shard \d+\/\d+ took ([\d.]+) min/.exec(line);
    if (took) {
      job.minutes = Number(took[1]);
      job.complete = true;
    }
    if (/^All \d+ test suites passed\.$/.test(line)) job.green = true;
    if (/^error: test run exceeded its time budget/.test(line)) job.complete = true;
    const failed = /^Failed test suites \(\d+\): (.+)$/.exec(line);
    if (failed) for (const name of failed[1]!.split(", ")) failedSuites.add(name);

    const start = /^=== (.+) ===$/.exec(line);
    const end = /^=== (.+): (\d+(?:\.\d+)?)s$/.exec(line);
    if (start || end) {
      if (start)
        job.suites.push({
          name: start[1]!,
          at,
          files: [],
          passes: 0,
          fails: 0,
          others: 0,
          ran: 0,
          errors: 0,
          followUps: 0,
          started: 0,
          finished: 0,
          strays: [],
          hidden: [],
        });
      else if (suite && suite.name === end![1]) suite.seconds = Number(end![2]);
      dropEarly();
      file = "";
      doubts = [];
      browserKilled = false;
      last = undefined;
      continue;
    }
    if (suite && line.startsWith(`##[error]Time budget exhausted during ${suite.name};`)) {
      job.budget = { suite: suite.name, at, doubts: [], endedItself: false };
      continue;
    }
    if (job.budget && line === stoppedNotice(job.budget.suite, "stopped")) {
      job.budget.stoppedAt = at;
      job.budget.doubts = doubts;
      doubts = [];
      continue;
    }
    if (job.budget && line === stoppedNotice(job.budget.suite, "crashing")) {
      job.budget.endedItself = true;
      job.others.push(raw);
      continue;
    }
    const itself = / ended by itself with exit code (\d+) after its time was up/.exec(line);
    if (job.budget && itself && line === stoppedNotice(job.budget.suite, Number(itself[1]))) {
      job.budget.endedItself = true;
      if (itself[1] !== "0") failedSuites.add(job.budget.suite);
      if (Number(itself[1]) > 1) job.others.push(raw);
      continue;
    }
    if (crash.test(line) || /^error: script ".+" exited with code (?!1$)\d+$/.test(line)) job.others.push(raw);
    if (!suite) continue;

    const group = /^##\[group\](\S+):$/.exec(line);
    if (group) {
      file = group[1]!;
      last = undefined;
      if (!suite.files.includes(file)) suite.files.push(file);
      continue;
    }
    if (line.startsWith("$ ") && suite.files.length === 0) suite.command ??= line;
    if (line.startsWith("##[")) continue;
    if (/^bun test v\d/.test(line)) suite.started += 1;
    const counted = /^ (\d+) (pass|fail|skip|todo)$/.exec(line);
    if (counted) suite[counted[2] === "pass" ? "passes" : counted[2] === "fail" ? "fails" : "others"] += Number(counted[1]);
    const summary = /^Ran (\d+) tests? across \d+ files?\./.exec(line);
    if (summary) {
      suite.finished += 1;
      suite.ran += Number(summary[1]);
      suite.mismatch ??= miscount(job, suite);
    }
    const errors = /^ (\d+) errors?$/.exec(line);
    if (errors) suite.errors += Number(errors[1]);

    if (line === "# Unhandled error between tests") {
      const block: string[] = [];
      let rules = 0;
      while (rules < 2 && index + 1 < lines.length) {
        index += 1;
        if (/^-{10,}$/.test(lines[index]!.text)) rules += 1;
        else block.push(lines[index]!.text);
      }
      const heads = block.filter((entry) => errorHead.test(entry));
      // Bun ends the browser of a test that reached its limit. The step that the test was waiting for then fails, which is
      // the same event a second time. Only this exact form counts as that; every other late error is one of its own.
      const consequence =
        rules === 2 && last?.limit && last.browserKilled && heads.length > 0 && heads.every((head) => /has been closed\b/.test(head));
      // Bun ends the processes of a test at its limit. Without a result since then, that test is the one that comes next.
      if (browserKilled) early.push({ raw, message: heads[0] ?? line });
      else if (consequence) suite.followUps += 1;
      else if (last) last.errors.push(heads[0] ?? line);
      else job.others.push(`${raw}: ${heads[0] ?? "without a message"}`);
      continue;
    }

    const result = resultLine.exec(line);
    if (!result) {
      if (hiddenResult.test(line)) suite.hidden.push(line);
      const note = /^\s+\^ (.+)$/.exec(line);
      const limit = note ? /^this test timed out after (\d+)ms\.$/.exec(note[1]!) : undefined;
      if (last && note) {
        if (limit && !last.limit) last.limit = { ms: Number(limit[1]), line: raw };
        else last.errors.push(note[1]!);
      } else if (/^killed \d+ dangling process/.test(line)) browserKilled = true;
      else if (suspicious.test(line) && !line.startsWith("$ ")) doubts.push(line);
      else if (stackLine.test(line) && !doubts.some(printedError)) doubts.push(line);
      continue;
    }
    const status = result[1]!;
    const ms = Number(result[3] ?? 0);
    last = undefined;
    if (status !== "fail")
      suite.strays.push(...doubts.filter(printedError).map((error) => ({ line: error, before: `${file}\n${result[2]!}` })));
    if (status === "pass") job.results.push({ suite: suite.name, file, name: result[2]!, status, ms, at });
    if (status === "fail") {
      // Bun lists the failed tests of a suite once more at its end.
      const repeated = `${suite.name}\n${line}`;
      if (!seen.has(repeated)) {
        seen.add(repeated);
        last = { suite: suite.name, file, name: result[2]!, status, ms, at, line: raw, errors: doubts, browserKilled };
        last.errors.push(...early.map(({ message }) => message));
        early = [];
        job.red.push(last);
        job.results.push(last);
      }
    }
    dropEarly();
    doubts = [];
    browserKilled = false;
  }
  dropEarly();
  // The job reported its end only when the step ended too.
  job.complete &&= job.green || ended;

  for (const suite of job.suites) {
    const tests = job.red.filter((test) => test.suite === suite.name);
    const unknown = unknownEnd(job, suite, failedSuites);
    if (unknown) job.others.push(unknown);
    const known = suite.followUps + tests.filter((test) => test.errors.length > 0).length;
    if (suite.errors > known) job.others.push(`The suite ${suite.name} counts ${suite.errors} errors beside its tests.`);
  }
  return job;
};

export type Graph = ReturnType<typeof workspaceGraph>;

/** Files outside every package that no test of a package can notice: a release entry, and the plan of the shards. */
const unread = /^(?:\.changeset\/[^/]+\.md|scripts\/test-weights\.json)$/;

/** The folder of the package that a suite belongs to. */
const packageOf = (suite: string, graph: Graph): string | undefined =>
  [...graph]
    .filter(([, { name }]) => suite === name || suite.startsWith(`${name} `))
    .toSorted(([, a], [, b]) => b.name.length - a.name.length)[0]?.[0];

/** The folder of the package that a file belongs to. */
const folderOf = (file: string, graph: Graph): string | undefined =>
  [...graph.keys()].toSorted((a, b) => b.length - a.length).find((dir) => file.startsWith(`${dir}/`));

/** The step that first led to a package, and whether declared dependencies alone lead there. */
type Way = { from?: string; by: "dependsOn" | "references"; declared: boolean };

/**
 * Every package that this one uses over any number of steps: first what declared dependencies alone lead to, then what is
 * reached only because some package on the way reads another one without declaring it.
 */
const waysFrom = (own: string, graph: Graph): Map<string, Way> => {
  const ways = new Map<string, Way>([[own, { by: "dependsOn", declared: true }]]);
  // A map hands out the entries that are added while it is read, so each pass follows every step.
  for (const edges of [["dependsOn"], ["dependsOn", "references"]] as const)
    for (const [from] of ways)
      for (const by of edges)
        for (const dir of graph.get(from)?.[by] ?? []) if (!ways.has(dir)) ways.set(dir, { from, by, declared: edges.length === 1 });
  return ways;
};

/**
 * How the change reaches a suite, or `undefined` when it cannot: the suite's own package, and what that package declares as
 * a dependency over any number of steps.
 */
export const reachedBy = (suite: string, changed: readonly string[], graph: Graph): string | undefined => {
  const files = changed.filter((file) => !unread.test(file));
  const own = packageOf(suite, graph);
  if (!own) return changed.length > 0 ? `${suite} belongs to no package, so it can read every file` : undefined;
  const ways = waysFrom(own, graph);
  for (const file of files) {
    const dir = folderOf(file, graph);
    if (!dir) return `${file} lies outside every package, so it can reach each of them`;
    const way = ways.get(dir);
    if (!way?.declared) continue;
    const how = !way.from ? "is its own package" : `is a dependency of ${way.from === own ? "its package" : way.from}`;
    return `${file} is changed, and ${dir} ${how}`;
  }
  return undefined;
};

/**
 * A question for the person who decides, for each changed package that the packages of these suites do not declare. This
 * decides nothing: mostly a single test uses the other package, and the log does not show which. The way in the graph is
 * only an example. There are mostly others, and the graph does not know the helpers outside the packages.
 */
export const openNotes = (suites: readonly string[], changed: readonly string[], graph: Graph, test: string): string[] => {
  const touched = new Set(changed.flatMap((file) => folderOf(file, graph) ?? []));
  return [...new Set(suites.flatMap((suite) => packageOf(suite, graph) ?? []))].flatMap((own) => {
    const ways = waysFrom(own, graph);
    return [...touched].toSorted().flatMap((dir) => {
      if (ways.get(dir)?.declared) return [];
      const steps: string[] = [];
      for (let to = dir, way = ways.get(to); way?.from; to = way.from, way = ways.get(to))
        steps.unshift(way.by === "dependsOn" ? `${way.from} depends on ${to}` : `${way.from} reads ${to} without declaring it`);
      return [
        `${dir} is changed, and tests of ${own} can use it${steps.length > 0 ? `, for example because ${steps.join(", and ")}` : ""}. Look whether ${test} imports, reads or starts anything of ${dir}, no matter how: directly, through any other package, or through a helper in scripts/.`,
      ];
    });
  });
};

export type Verdict = "met" | "not met" | "no answer";
/** `notes` are questions that the logs cannot answer. Each needs an answer before the job starts again. */
export type Point = { verdict: Verdict; title: string; details: string[]; notes?: string[] };
export type Report = { verdict: Verdict; facts: string[]; points: Point[] };

export type Comparison = {
  commit: string;
  red: JobLog;
  greens: { label: string; log: JobLog }[];
  /** The changed files and the packages of the tested commit; a text says why they are not known. */
  change: { files: string[]; graph: Graph } | string;
  weights: TestWeights;
};

const key = (result: Pick<Result, "suite" | "file" | "name">) => `${result.suite}\n${result.file}\n${result.name}`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(ms < 9_950 ? 2 : 1)} s`;
const times = (factor: number) => factor.toFixed(1);
const clock = (at: number) => new Date(at).toISOString().slice(11, 19);
const day = (log: JobLog) => (log.suites[0] ? new Date(log.suites[0].at).toISOString().slice(0, 10) : "");

/** Tests that passed, by suite, file and name. A name that a file uses twice cannot be told apart, so it is left out. */
const passedTests = (log: JobLog): Map<string, Result> => {
  const passed = new Map<string, Result>();
  const names = new Set<string>();
  for (const result of log.results) {
    if (names.has(key(result))) passed.delete(key(result));
    else if (result.status === "pass") passed.set(key(result), result);
    names.add(key(result));
  }
  return passed;
};

/**
 * Whether both jobs planned the same suites. The red one may have ended before it reached the last of them. The files in
 * each suite are compared by `sameFiles`.
 */
const sameCut = (red: JobLog, green: JobLog) =>
  red.selection === green.selection &&
  red.shard?.index === green.shard?.index &&
  red.shard?.total === green.shard?.total &&
  red.planned?.suites === green.planned?.suites &&
  red.suites.every((suite, index) => suite.name === green.suites[index]?.name);

/**
 * Whether both ran the same test files in this suite. Files can move between two parts of a package without a new name for
 * either. A suite that was cut shows only its first files, but its command names all files of its part.
 */
const sameFiles = (red: Suite, green: Suite): boolean =>
  red.command === green.command &&
  (red.seconds === undefined || red.files.length === green.files.length) &&
  red.files.every((file, index) => file === green.files[index]);

/** The errors of a suite that stand at no such place in the other log. */
const withoutMatch = (strays: readonly Stray[], other: readonly Stray[]): Stray[] => {
  const left = other.map(({ line, before }) => `${before}\n${line}`);
  return strays.filter(({ line, before }) => {
    const match = left.indexOf(`${before}\n${line}`);
    if (match !== -1) left.splice(match, 1);
    return match === -1;
  });
};

/**
 * Whether the log of a stopped suite can be read without a doubt. Its last test process has no summary that would count
 * the results, so a lost one shows only here: each line that can be a result must be understood, and the results must be
 * the same as in the green runs, in the same order, up to where the suite was stopped.
 */
const readStopped = (suite: Suite, red: JobLog, greens: readonly { label: string; log: JobLog }[]): Point => {
  const names = (log: JobLog) => log.results.filter((result) => result.suite === suite.name).map((result) => key(result));
  const short = (name: string | undefined) => (name === undefined ? "nothing" : `"${name.split("\n").slice(2).join(" ")}"`);
  const errors =
    greens
      .map(({ log }) => withoutMatch(suite.strays, log.suites.find(({ name }) => name === suite.name)?.strays ?? []))
      .toSorted((a, b) => a.length - b.length)[0] ?? suite.strays;
  const here = names(red);
  const unknown = greens.flatMap(({ label, log }) => {
    const there = names(log);
    const index = here.findIndex((name, position) => name !== there[position]);
    return index === -1
      ? []
      : [
          `Result ${index + 1} of the suite is ${short(here[index])}, but ${short(there[index])} in ${label}. A result may be missing, stand there twice, or come in another order.`,
        ];
  });
  if (greens.length === 0) unknown.push("No green run of the same day with the same files in this suite shows which results belong here.");
  return {
    verdict: errors.length + suite.hidden.length > 0 ? "not met" : unknown.length > 0 ? "no answer" : "met",
    title: "Every line of the stopped suite that can be a result is understood",
    details: [
      ...errors.slice(0, 5).map(({ line }) => `An error belongs to no red test: ${line.trim().slice(0, 200)}`),
      ...suite.hidden.slice(0, 5).map((line) => `A result stands behind other text: ${line.trim().slice(0, 200)}`),
      ...unknown,
    ],
  };
};

/** Judges the red job. It never says "met" for something that the logs do not show. */
export const compare = ({ commit, red, greens, change, weights }: Comparison): Report => {
  const facts: string[] = [];
  const points: Point[] = [];
  const report = (): Report => {
    const verdicts = points.map((point) => point.verdict);
    const verdict = verdicts.includes("not met") ? "not met" : verdicts.includes("no answer") || points.length === 0 ? "no answer" : "met";
    return { verdict, facts, points };
  };
  const unusable = (title: string): Report => {
    points.push({ verdict: "no answer", title, details: [] });
    return report();
  };

  if (red.green) return unusable("The job is green, so there is nothing to compare.");
  if (!red.complete) return unusable("The log of the red job is cut off: it does not hold the end of the test run.");
  if (!red.tested) return unusable("The log of the red job does not name its commit.");
  if (![red.head, red.tested].some((sha) => sha?.startsWith(commit)))
    return unusable(`The log of the red job belongs to another commit: ${red.head ?? red.tested}.`);
  if (!red.results.some((result) => result.ms > 0) || red.limitMinutes === undefined || !red.shard)
    return unusable("The log of the red job holds no times of tests.");

  // Which green runs count.
  const usable: { label: string; log: JobLog; passed: Map<string, Result>; otherFiles: string[] }[] = [];
  let newCut: string | undefined;
  // A run of only some workspaces has parts of its own, which differ with every selection, so it shows no new cut.
  const testedAll = /--workspaces all(?= |$)/.test(red.selection ?? "");
  const starts = new Set<number>();
  for (const { label, log } of greens) {
    const began = log.suites[0]?.at ?? 0;
    const reason = !log.green
      ? "it is not green, or its log is cut off"
      : log.others.length > 0
        ? `something in it is red or missing: ${log.others[0]}`
        : !log.results.some((result) => result.ms > 0)
          ? "it holds no times of tests"
          : day(log) !== day(red)
            ? `it is of another day, ${day(log)}`
            : starts.has(began)
              ? "it is the same run a second time"
              : !sameCut(red, log)
                ? "its parts were cut in another way, or it is another job"
                : undefined;
    starts.add(began);
    if (!reason) {
      const otherFiles = red.suites.filter((suite, index) => !sameFiles(suite, log.suites[index]!)).map(({ name }) => name);
      if (otherFiles.length > 0) {
        facts.push(`Left out ${label} for ${otherFiles.join(", ")}: it ran other test files there.`);
        if (testedAll) newCut = label;
      }
      const same = {
        ...log,
        suites: log.suites.filter(({ name }) => !otherFiles.includes(name)),
        results: log.results.filter(({ suite }) => !otherFiles.includes(suite)),
      };
      usable.push({ label, log: same, passed: passedTests(same), otherFiles });
    } else {
      facts.push(`Left out ${label}: ${reason}.`);
      if (
        testedAll &&
        log.green &&
        day(log) === day(red) &&
        log.selection === red.selection &&
        log.shard?.index === red.shard.index &&
        !sameCut(red, log)
      )
        newCut = label;
    }
  }
  facts.push(
    `Red job: shard ${red.shard.index}/${red.shard.total} (${red.selection}), commit ${red.head ?? red.tested}, ${day(red)}, first suite at ${clock(red.suites[0]!.at)} UTC.`,
    ...usable.map(({ label, log }) => `Green run ${label}: commit ${log.head ?? log.tested}, ${log.minutes} min.`),
  );

  const usualMs = (test: Pick<Result, "suite" | "file" | "name">): number | undefined => {
    const found = usable.flatMap(({ passed }) => passed.get(key(test))?.ms ?? []);
    return found.length > 0 ? median(found) : undefined;
  };

  // The slowdown of the job.
  const pairs = [...passedTests(red).values()].flatMap((test) => {
    const usual = usualMs(test);
    return usual !== undefined && usual >= measuredMs ? [{ test, usual, factor: test.ms / usual }] : [];
  });
  const enough = pairs.length >= leastTests;
  const slowdown = enough ? median(pairs.map((pair) => pair.factor)) : undefined;
  const slowest = enough ? Math.max(...pairs.map((pair) => pair.factor)) : undefined;
  const began = red.suites[0]!.at;
  const finished = red.budget?.at ?? red.results.at(-1)!.at;
  const quarter = (finished - began) / 4;
  const quarters = [0, 1, 2, 3].map((part) =>
    pairs.filter(({ test }) => {
      const position = Math.min(3, Math.max(0, Math.floor((test.at - began) / quarter)));
      return position === part;
    }),
  );
  if (slowdown !== undefined) {
    const total = (values: number[]) => `${(values.reduce((sum, value) => sum + value, 0) / 1000).toFixed(0)} s`;
    facts.push(
      `Slowdown: ${times(slowdown)} times in the median, ${times(Math.min(...pairs.map((pair) => pair.factor)))} to ${times(slowest!)}, over the ${pairs.length} tests that passed in both and take at least 0.2 s in the green run (${total(pairs.map((pair) => pair.usual))} there, ${total(pairs.map((pair) => pair.test.ms))} here).`,
      `Median in the four quarters of the job: ${quarters.map((part) => (part.length > 0 ? times(median(part.map((pair) => pair.factor))) : "no test")).join(", ")}.`,
    );
  }

  /** The change point for these suites. */
  const reach = (suite: string): string | undefined => (typeof change === "string" ? change : reachedBy(suite, change.files, change.graph));

  if (red.red.length === 0 && !red.budget && red.others.length === 0)
    return unusable("No test is red and the job did not reach its limit, so the slow machine does not explain it.");
  points.push({
    verdict: red.others.length > 0 ? "not met" : "met",
    title: "Nothing is red beside the tests below",
    details: red.others,
  });

  // How slow the machine was. Also asked when nothing is red: a test that hangs reaches the limit of the job on any machine.
  const slowTitle = `Every measured test took at least ${leastSlowdown} times as long, from the start of the job to its end`;
  if (!enough) {
    points.push({
      verdict: "no answer",
      title: slowTitle,
      details: [
        usable.length === 0
          ? "No green run of the same day and the same cut was given."
          : `Only ${pairs.length} tests can be compared; fewer than ${leastTests} do not show how slow the machine was.`,
      ],
    });
  } else {
    const fast = pairs.filter((pair) => pair.factor < leastSlowdown).toSorted((a, b) => a.factor - b.factor);
    const gaps = quarters.flatMap((part, index) =>
      part.length === 0
        ? [`No measured test ended between ${clock(began + index * quarter)} and ${clock(began + (index + 1) * quarter)} UTC.`]
        : [],
    );
    points.push({
      verdict: fast.length > 0 ? "not met" : gaps.length > 0 ? "no answer" : "met",
      title: slowTitle,
      details: [
        ...fast
          .slice(0, 5)
          .map(
            ({ test, usual, factor }) =>
              `"${test.name}" took only ${times(factor)} times as long: ${seconds(usual)} and ${seconds(test.ms)}.`,
          ),
        ...(fast.length > 5 ? [`${fast.length - 5} more took less than ${leastSlowdown} times as long.`] : []),
        ...gaps,
      ],
    });
  }

  // The red tests.
  if (red.red.length > 0) {
    for (const test of red.red) {
      const usual = usualMs(test);
      const wrong: string[] = [];
      const unknown: string[] = [];
      if (!test.limit) wrong.push("It did not reach its own time limit.");
      for (const error of new Set(test.errors)) wrong.push(`It has another error: ${error.trim().slice(0, 200)}`);
      const details = [test.limit?.line ?? test.line];
      if (usual === undefined) unknown.push("It has no usual time: no green run with the same files passed it, or its name is used twice.");
      else if (test.limit) {
        details.push(`Usual time ${seconds(usual)}, its limit ${seconds(test.limit.ms)}.`);
        if (slowdown === undefined) unknown.push("Without the slowdown of the job its expected time is not known.");
        else {
          const expected = usual * slowdown;
          details.push(`Usual time × slowdown: ${seconds(usual)} × ${times(slowdown)} = ${seconds(expected)}.`);
          if (expected < test.limit.ms) wrong.push("Even this slow it should have ended within its limit.");
        }
      }
      points.push({
        verdict: wrong.length > 0 ? "not met" : unknown.length > 0 ? "no answer" : "met",
        title: `Only its time limit made "${test.name}" red`,
        details: [...details, ...wrong, ...unknown],
      });
    }
  }

  // A stopped test has no result. It may hang, or it had failed and was still cleaning up, so the same is asked for it.
  const undecided = [...new Set([...red.red.map((test) => test.suite), ...(red.budget ? [red.budget.suite] : [])])];
  if (undecided.length > 0) {
    const title = "The change touches neither the package of a red or stopped test nor one of its dependencies";
    if (typeof change === "string") points.push({ verdict: "no answer", title, details: [change] });
    else {
      const found = undecided.flatMap((suite) => {
        const how = reach(suite);
        return how ? [`${suite}: ${how}.`] : [];
      });
      const notes = openNotes(undecided, change.files, change.graph, "the red or stopped test");
      // Without a package it is not known what the test uses.
      const known = undecided.some((suite) => packageOf(suite, change.graph) !== undefined && reach(suite) !== undefined);
      points.push({ verdict: known ? "not met" : found.length > 0 ? "no answer" : "met", title, details: found, notes });
    }
  }

  if (!red.budget) return report();

  // What was running when the time was up.
  const { budget } = red;
  const suite = red.suites.findLast((candidate) => candidate.name === budget.suite);
  if (!suite) return unusable(`The log does not hold the start of ${budget.suite}, which was running at the limit.`);
  if (!budget.endedItself) {
    points.push(
      readStopped(
        suite,
        red,
        usable.filter(({ otherFiles }) => !otherFiles.includes(suite.name)),
      ),
    );
    const title = "The test that was stopped shows no error and had not run longer than this machine explains";
    const previous = red.results.findLast((result) => result.suite === suite.name);
    const ran = (budget.stoppedAt ?? 0) - (previous?.at ?? suite.at);
    // Bun runs the tests in the same order each time, so the green run knows which one came next.
    const next = usable.flatMap(({ log }) => {
      const results = log.results.filter((result) => result.suite === suite.name);
      const position = previous ? results.findIndex((result) => key(result) === key(previous)) : -1;
      if (previous && results.findLastIndex((result) => key(result) === key(previous)) !== position) return [];
      const test = results[position + 1];
      const from = previous ? results[position]?.at : log.suites.find((candidate) => candidate.name === suite.name)?.at;
      return test && from !== undefined ? [{ name: test.name, ms: test.at - from }] : [];
    });
    if (budget.stoppedAt === undefined || next.length === 0) {
      points.push({
        verdict: "no answer",
        title,
        details: [
          budget.stoppedAt === undefined
            ? "The runner does not name what it stopped, so the log does not show what was running."
            : "No green run of the same day with the same files in this suite shows which test came next.",
        ],
      });
    } else {
      const usual = median(next.map((test) => test.ms));
      const most = slowdown === undefined ? undefined : Math.max(stoppedNoiseMs, usual * slowdown);
      points.push({
        verdict: budget.doubts.length > 0 || (most !== undefined && ran > most) ? "not met" : most === undefined ? "no answer" : "met",
        title,
        details: [
          ...budget.doubts.map((line) => `It had printed an error: ${line.trim().slice(0, 200)}`),
          `By the order of the green run it was "${next[0]!.name}". It had run for ${seconds(ran)}; usually it is done after ${seconds(usual)}.`,
          most === undefined
            ? `Fewer than ${leastTests} tests can be compared, so its expected time is not known.`
            : `At the slowdown of the job, ${times(slowdown!)} times, it may take ${seconds(most)}.`,
        ],
      });
    }
  }

  // The lost time.
  const title = `Without the lost time the job would have ended within its ${red.limitMinutes} minutes`;
  const table = red.selection?.includes("--integration")
    ? weights.integration
    : red.selection?.includes("--browser")
      ? weights.browser
      : weights.unit;
  const unknown =
    "no usual time. It takes two green runs of the same day with the same files, or a weight and two runs of all tests that show a new cut";
  const whole = usable.filter(({ otherFiles }) => otherFiles.length === 0);
  const usualJob = whole.length >= 2 ? median(whole.map(({ log }) => log.minutes ?? 0)) : newCut ? red.planned?.minutes : undefined;
  if (usualJob === undefined) {
    points.push({ verdict: "no answer", title, details: [`The job has ${unknown}.`] });
    return report();
  }
  const details = [
    whole.length >= 2
      ? `The usual job takes ${usualJob.toFixed(1)} min, the median of ${whole.length} green runs of the day.`
      : `The usual job takes ${usualJob.toFixed(1)} min by the weights in scripts/test-weights.json: ${newCut} shows that the parts were cut in a new way that day.`,
  ];
  const reachable: string[] = [];
  const counted: string[] = [];
  let lost = 0;
  for (const entry of red.suites) {
    const cut = entry === suite;
    if (!cut && entry.seconds === undefined) continue;
    const how = reach(entry.name);
    if (how) {
      reachable.push(`${entry.name}: not counted. ${how}.`);
      continue;
    }
    let part: { here: number; usual: number; what: string } | undefined;
    const runs = usable.flatMap(({ log }) => log.suites.find((candidate) => candidate.name === entry.name)?.seconds ?? []);
    const weight = newCut ? table[entry.name] : undefined;
    if (runs.length >= 2 && cut) {
      const tests = [...passedTests(red).values()].flatMap((test) => {
        const usual = test.suite === entry.name ? usualMs(test) : undefined;
        return usual === undefined ? [] : [{ here: test.ms / 1000, usual: usual / 1000 }];
      });
      part = {
        here: tests.reduce((sum, test) => sum + test.here, 0),
        usual: tests.reduce((sum, test) => sum + test.usual, 0),
        what: `its ${tests.length} tests that passed in both`,
      };
    } else if (runs.length >= 2) part = { here: entry.seconds!, usual: median(runs), what: "the whole suite" };
    else if (weight !== undefined) {
      // A suite that was cut counts only what it ran beyond its whole weight.
      const here = entry.seconds ?? (budget.at - entry.at) / 1000;
      part = {
        here: cut ? Math.max(here, weight) : here,
        usual: weight,
        what: `${cut ? "until it was cut" : "the whole suite"}, by its weight`,
      };
    }
    if (!part) {
      details.push(`${entry.name}: not counted, ${unknown}.`);
      continue;
    }
    // What goes beyond the slowdown of the job is not the machine: a test that hung for a while, for example.
    const explained = Math.min(part.here, part.usual * (slowdown ?? 1));
    lost += explained - part.usual;
    counted.push(entry.name);
    details.push(
      `${entry.name}, ${part.what}: ${part.here.toFixed(0)} s, usually ${part.usual.toFixed(0)} s, lost ${(explained - part.usual).toFixed(0)} s.${explained < part.here ? ` The slowdown explains only ${explained.toFixed(0)} s.` : ""}`,
    );
  }
  details.push(...reachable.slice(0, 3));
  if (reachable.length > 3) details.push(`${reachable.length - 3} more suites are not counted, because the change can reach them too.`);
  const notes = typeof change === "string" ? [] : openNotes(counted, change.files, change.graph, "a slow test in the lost time");
  const together = usualJob + lost / 60;
  details.push(
    `With the lost ${(lost / 60).toFixed(1)} min the usual job takes ${together.toFixed(1)} min, ${together > red.limitMinutes ? "more" : "not more"} than ${red.limitMinutes} min.`,
  );
  points.push({ verdict: together > red.limitMinutes ? "met" : "not met", title, details, notes });
  return report();
};

/** The last line for a job whose points are all met. The notes stay open until a person answers them in the comment. */
const allMet = (notes: number) =>
  notes === 0
    ? "**Every point is met.** The proof belongs into #6685 before the job starts again, once for this commit."
    : `**Every point is met, but ${notes === 1 ? "1 note is" : `${notes} notes are`} open.** The job does not start again before each one is answered in the comment in #6685, beside the proof. If a test uses the changed package, the job does not start again at all. Otherwise it starts once for this commit.`;

/** Markdown for the comment in #6685. */
export const formatReport = ({ verdict, facts, points }: Report): string =>
  [
    ...facts.map((fact) => `- ${fact}`),
    "",
    ...points.flatMap(({ verdict: own, title, details, notes = [] }) => [
      `- **${own}:** ${title}`,
      ...[...details, ...notes.map((note) => `Note: ${note}`)].map((detail) => `  - ${detail}`),
    ]),
    "",
    verdict === "met"
      ? allMet(points.flatMap(({ notes = [] }) => notes).length)
      : verdict === "not met"
        ? `**Not met:** ${points.filter((point) => point.verdict === "not met").length} of ${points.length} points. The job does not start again.`
        : "**No answer.** Without an answer the job does not start again.",
  ].join("\n");

const repository = "https://github.com/k2b-dev/cloud.git";

const git = (...args: string[]): string | undefined => {
  const result = Bun.spawnSync(["git", ...args], { cwd: workspaceRoot, stdout: "pipe", stderr: "pipe" });
  return result.exitCode === 0 ? result.stdout.toString() : undefined;
};

/** The change that the job tested, and the packages as they were in exactly this commit, not in the current checkout. */
const readChange = (red: JobLog): Pick<Comparison, "change" | "weights"> => {
  const none: TestWeights = { browser: {}, unit: {}, integration: {} };
  const { base, tested } = red;
  if (!base || !tested) return { change: "The log names no base, so the change is not known.", weights: none };
  for (const sha of [base, tested]) {
    if (git("cat-file", "-e", `${sha}^{commit}`) === undefined && git("fetch", "--quiet", "--no-tags", repository, sha) === undefined)
      return { change: `The commit ${sha} cannot be read, so the change is not known.`, weights: none };
  }
  const files = git("diff", "--name-only", "--no-renames", "-z", base, tested)?.split("\0").filter(Boolean);
  if (!files || files.length === 0)
    return { change: "The commit changes nothing against its base, so the change is not known.", weights: none };
  const root = mkdtempSync(join(tmpdir(), "compare-slow-job-"));
  try {
    const archive = join(root, "tree.tar");
    if (git("archive", `--output=${archive}`, tested) === undefined || Bun.spawnSync(["tar", "-xf", archive, "-C", root]).exitCode !== 0)
      return { change: `The packages of ${tested} cannot be read.`, weights: none };
    const weights: TestWeights = JSON.parse(readFileSync(join(root, "scripts/test-weights.json"), "utf8"));
    return { change: { files, graph: workspaceGraph(root) }, weights };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const usage = `Compare the log of a red test job with green runs of the same job.

Usage: bun scripts/compare-slow-job.ts --commit <sha> --red <log> --green <log> [<log>...]

  --commit <sha>  The commit whose job is red: the head of the pull request, or the commit of the queue entry.
  --red <log>     The log of the red job.
  --green <log>   Logs of the same job in green runs of the same day. Two or more are needed for the lost time.

A log is a file, or the number of a job, which is then read once from GitHub with gh or gh-agent. A log with other
parts than the red job shows only that the parts were cut in a new way that day, and only if both ran all tests.

It prints each point of "When a job may be started again" in contributing/testing-ci.md. It starts nothing and writes
nothing on GitHub. Exit code 0: every point is met. 1: a point is not met. 2: no answer.

Each "Note" asks whether a test uses a changed package at all, also through another package or through a helper in
scripts/. The logs do not show it, and exit code 0 does not answer it. The job does not start again before each one is
answered in the comment in #6685.`;

const readLog = async (source: string): Promise<{ label: string; log: JobLog }> => ({
  label: basename(source),
  log: parseJobLog(/^\d+$/.test(source) ? await readJobLog(Number(source)) : readFileSync(source, "utf8")),
});

const run = async (): Promise<Verdict> => {
  const values: Record<"--commit" | "--red" | "--green", string[]> = { "--commit": [], "--red": [], "--green": [] };
  let option: keyof typeof values | undefined;
  for (const arg of Bun.argv.slice(2)) {
    if (arg === "--commit" || arg === "--red" || arg === "--green") option = arg;
    else if (option && !arg.startsWith("--")) values[option].push(arg);
    else throw new Error(`unexpected argument "${arg}"; use --help for usage`);
  }
  const [commit] = values["--commit"];
  const [source] = values["--red"];
  if (!commit || !/^[0-9a-f]{10,40}$/.test(commit) || values["--commit"].length !== 1)
    throw new Error("--commit expects one commit with at least 10 characters");
  if (!source || values["--red"].length !== 1) throw new Error("--red expects one log");
  if (values["--green"].length === 0) throw new Error("--green expects at least one log");
  const { log: red } = await readLog(source);
  const greens = [];
  for (const green of values["--green"]) greens.push(await readLog(green));
  const report = compare({ commit, red, greens, ...readChange(red) });
  console.log(formatReport(report));
  return report.verdict;
};

if (import.meta.main) {
  if (Bun.argv.includes("--help")) console.log(usage);
  else {
    try {
      process.exitCode = { met: 0, "not met": 1, "no answer": 2 }[await run()];
    } catch (error) {
      console.error(`compare-slow-job: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 2;
    }
  }
}
