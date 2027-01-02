import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testShardCounts } from "./affected-workspaces";
import {
  discoverTestSuites,
  median,
  planShards,
  shardTargetMinutes,
  suiteDrift,
  suiteWeight,
  type TestSuite,
  type TestWeights,
  unmeasuredRank,
} from "./run-tests";

/** Read only one log's completed suite timing lines, keeping the slowest observation of each suite. */
export const parseSuiteTimes = (log: string): Map<string, number> => {
  const times = new Map<string, number>();
  const timing = /^(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z )?=== (.+): (\d+(?:\.\d+)?)s$/;
  for (const line of log.split(/\r?\n/)) {
    const match = timing.exec(line);
    if (!match) continue;
    const name = match[1]!;
    const seconds = Number(match[2]);
    if (Number.isFinite(seconds)) times.set(name, Math.max(times.get(name) ?? 0, seconds));
  }
  return times;
};

/**
 * Suites a shard's time budget cut, with how long each had run when it was cut: a lower bound of its time. The runner
 * logs a suite's start (`=== name ===`) and the cut (`Time budget exhausted during name;`), each with its timestamp.
 */
export const parseCutSuites = (log: string): Map<string, number> => {
  const started = new Map<string, number>();
  const cut = new Map<string, number>();
  const stamped = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) (.*)$/;
  for (const line of log.split(/\r?\n/)) {
    const match = stamped.exec(line);
    if (!match) continue;
    const at = Date.parse(match[1]!);
    const start = /^=== (.+) ===$/.exec(match[2]!);
    if (start) started.set(start[1]!, at);
    const stop = /Time budget exhausted during (.+?);/.exec(match[2]!);
    const from = stop ? started.get(stop[1]!) : undefined;
    if (stop && from !== undefined) cut.set(stop[1]!, Math.max(cut.get(stop[1]!) ?? 0, (at - from) / 1000));
  }
  return cut;
};

/** The maintainer's agents use their own account through `gh-agent`; CI and everyone else have `gh`. */
const github = (args: string[]): string => {
  const result = Bun.spawnSync([Bun.which("gh-agent") ?? "gh", ...args], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0)
    throw new Error(`GitHub API request failed: ${result.stderr.toString().trim() || "could not fetch workflow data"}`);
  return result.stdout.toString();
};

/**
 * A job log holds colors, and a newer `gh` prints such a response only with an option that an older one does not know.
 * So `gh` only signs in here. The token goes to the API alone, never on to the storage it redirects the log to.
 */
const readJobLog = async (id: number): Promise<string> => {
  const token = github(["auth", "token"]).trim();
  const api = process.env.GITHUB_API_URL || "https://api.github.com";
  let response: Response;
  try {
    response = await fetch(`${api}/repos/k2b-dev/cloud/actions/jobs/${id}/logs`, {
      headers: { authorization: `Bearer ${token}` },
      redirect: "manual",
    });
    const location = response.headers.get("location");
    if (location) response = await fetch(location);
  } catch {
    // The error of a request can quote its headers or the signed address of the log.
    throw new Error("the log download failed before GitHub answered");
  }
  if (!response.ok) throw new Error(`the log download failed: HTTP ${response.status}`);
  return response.text();
};

const logAdvice = "Check that gh or gh-agent is signed in and may read the Actions of k2b-dev/cloud, or select newer runs with --run.";

const modes = ["browser", "unit", "integration"] as const;

/** Failed jobs still measured completed suites; an aborted tail is not a complete observation. */
export const collectJobTimes = async (
  jobs: unknown[],
  readLog: (id: number) => string | Promise<string>,
  selectedModes: readonly (keyof TestWeights)[] = modes,
) => {
  const times = { browser: new Map<string, number>(), unit: new Map<string, number>(), integration: new Map<string, number>() };
  const cut = { browser: new Map<string, number>(), unit: new Map<string, number>(), integration: new Map<string, number>() };
  for (const job of jobs) {
    if (typeof job !== "object" || job === null || !("name" in job) || typeof job.name !== "string") {
      throw new Error("malformed job response");
    }
    const mode = jobMode(job.name);
    if (!mode || !selectedModes.includes(mode)) continue;
    if ("conclusion" in job && job.conclusion === "skipped") continue;
    if (
      !("conclusion" in job) ||
      typeof job.conclusion !== "string" ||
      !["success", "failure", "timed_out", "cancelled"].includes(job.conclusion)
    ) {
      throw new Error(`${job.name}: expected success, failure, timed_out, or cancelled before importing measurements`);
    }
    if (!("id" in job) || typeof job.id !== "number" || !Number.isSafeInteger(job.id) || job.id <= 0) {
      throw new Error(`${job.name}: invalid job id`);
    }
    const log = await readLog(job.id);
    for (const [name, seconds] of parseSuiteTimes(log)) {
      times[mode].set(name, Math.max(times[mode].get(name) ?? 0, seconds));
    }
    for (const [name, seconds] of parseCutSuites(log)) {
      cut[mode].set(name, Math.max(cut[mode].get(name) ?? 0, seconds));
    }
  }
  return { ...times, cut };
};

/** One time per suite over several runs: the median, so a single slow runner cannot set a weight (#6641). */
export const medianTimes = (runs: readonly Map<string, number>[]): Map<string, number> => {
  const observed = new Map<string, number[]>();
  for (const times of runs) {
    for (const [name, seconds] of times) observed.set(name, [...(observed.get(name) ?? []), seconds]);
  }
  return new Map([...observed].map(([name, seconds]) => [name, median(seconds)]));
};

/**
 * Replace measured suites with this window's times; keep the unexecuted tail and prune deleted suites. A suite the
 * budget cut has no complete time, but it ran at least as long as it was cut after: its weight never stays below that
 * (#4594: a stale weight kept planning a grown suite into a full shard, which cut it again).
 */
export const refreshSuiteWeights = (
  suites: TestSuite[],
  previous: Record<string, number>,
  times: Map<string, number>,
  cut: Map<string, number> = new Map(),
) =>
  Object.fromEntries(
    suites
      .filter((suite) => times.has(suite.name) || previous[suite.name] !== undefined || cut.has(suite.name))
      .map((suite) => [suite.name, times.get(suite.name) ?? Math.max(previous[suite.name] ?? 0, cut.get(suite.name) ?? 0)] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, seconds]) => [name, Math.round(seconds * 10) / 10] as const),
  );

/**
 * Both the old single integration job and the matrix jobs use the integration table. The WebKit shards come from a shared
 * workflow, so GitHub puts the name of the job that calls it in front.
 */
export const jobMode = (name: string): keyof TestWeights | undefined => {
  const match = /^(?:webkit \/ )?(unit|webkit|integration)(?: \(\d+\))?$/.exec(name);
  return match ? (match[1] === "webkit" ? "browser" : match[1] === "integration" ? "integration" : "unit") : undefined;
};

/** A shard cannot split a suite, even when more runners are available. */
export const recommendShardCount = (
  suites: TestSuite[],
  table: Record<string, number>,
  targetMinutes = 15,
  minimum = 1,
  rank = 0.5,
): number | undefined => {
  if (suites.length === 0 || suites.some((suite) => suiteWeight(suite.name, table, rank) > targetMinutes * 60)) return undefined;
  for (let total = minimum; total <= Math.max(minimum, suites.length); total += 1) {
    if (planShards(suites, total, table, rank).every((shard) => shard.seconds <= targetMinutes * 60)) return total;
  }
  return undefined;
};

/**
 * The shards of one mode that the measured suite times load with more than `suiteDrift` times their weights, one
 * Markdown line each. A whole table hides that: in thousands of seconds one grown suite hardly shows, in its shard it does.
 */
export const staleShards = (
  mode: string,
  suites: TestSuite[],
  table: Record<string, number>,
  times: Map<string, number>,
  total: number,
  rank = 0.5,
): string[] =>
  planShards(suites, total, table, rank).flatMap((shard, index) => {
    const measured = shard.suites.map((suite) => {
      const weight = suiteWeight(suite.name, table, rank);
      return { name: suite.name, weight, seconds: times.get(suite.name) ?? weight };
    });
    const seconds = measured.reduce((sum, suite) => sum + suite.seconds, 0);
    if (seconds <= shard.seconds * suiteDrift) return [];
    const grown = measured
      .filter((suite) => suite.seconds > suite.weight)
      .sort((a, b) => b.seconds - b.weight - (a.seconds - a.weight))
      .slice(0, 3)
      .map((suite) => `\`${suite.name}\` ${suite.seconds.toFixed(0)} s instead of ${suite.weight.toFixed(0)} s`);
    return [
      `- ${mode} shard ${index + 1}/${total}: ${seconds.toFixed(0)} s measured, ${shard.seconds.toFixed(0)} s planned (${(seconds / shard.seconds).toFixed(2)}x). ${grown.join(", ")}`,
    ];
  });

/** With fewer runs, one slow machine would make a shard look outdated, or set a weight. */
const neededRuns = 3;

const run = async (): Promise<void> => {
  const args = Bun.argv.slice(2);
  if (args.includes("--help")) {
    console.log(`Refresh measured test suite times from finished CI jobs.

Usage: bun scripts/test-weights.ts --run <id> [<id>...] [--mode browser|unit|integration]
       bun scripts/test-weights.ts --run <id> --run <id>
       bun scripts/test-weights.ts --check --run <id> [<id>...]

Select at least three recent runs, slow and failed ones included, not only green
runs. WebKit runs in full only in the nightly runs, unit and integration only in
the merge queue of main, so name three runs of each; each run counts for what it measured.
Without --mode, a mode that fewer than ${neededRuns} of the runs measured keeps its
weights, as --check leaves it out.
Requires gh or gh-agent to be signed in. Writes scripts/test-weights.json with the
median seconds per suite over the selected runs, so one slow runner cannot set a
weight, retaining previous measurements when the selected runs have no complete
observation. Only completed suites count; a suite the time budget cut keeps at
least the time it had run when it was cut.
Plans the current checkout, excluding Grids from integration, and prints the
smallest shard count at or below 11 minutes for WebKit, 15 for unit/integration.
The WebKit target reserves 2 minutes for warm-up and a measured 1.61x slowdown
within the unchanged 20-minute execution budget (contributing/testing.md).

With --check, as nightly runs it, nothing is written. It prints each full-set CI
shard whose suites took more than ${suiteDrift} times their weights, by the median of
the selected runs, and nothing when every shard is within that. It leaves out a
mode that fewer than ${neededRuns} of the runs measured, and says so.`);
    return;
  }
  let selectedModes: readonly (keyof TestWeights)[] = modes;
  const runs: string[] = [];
  let hasRun = false;
  let check = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--mode") {
      const mode = args[++index];
      const selected = modes.find((candidate) => candidate === mode);
      if (!selected) throw new Error("--mode expects browser, unit, or integration");
      selectedModes = [selected];
    } else if (arg === "--check") check = true;
    else if (arg === "--run") {
      if (!/^\d+$/.test(args[index + 1] ?? "")) throw new Error("--run expects a workflow run id");
      hasRun = true;
    } else if (hasRun && /^\d+$/.test(arg)) runs.push(arg);
    else throw new Error(`unexpected argument "${arg}"; use --help for usage`);
  }
  if (runs.length === 0) throw new Error("provide --run <id> [<id>...]; use --help for usage");

  const observed: Awaited<ReturnType<typeof collectJobTimes>>[] = [];
  const unread: { id: number; reason: string }[] = [];
  let read = 0;
  for (const id of runs) {
    // @json yields one JSON object per line, including when --paginate fetches several pages.
    const jobs = github([
      "api",
      "--paginate",
      `repos/k2b-dev/cloud/actions/runs/${id}/jobs?per_page=100`,
      "--jq",
      ".jobs[] | {id, name, conclusion} | @json",
    ]);
    try {
      observed.push(
        await collectJobTimes(
          jobs
            .split("\n")
            .filter((line) => line.trim())
            .map((line): unknown => JSON.parse(line)),
          async (jobId) => {
            try {
              const log = await readJobLog(jobId);
              read += 1;
              return log;
            } catch (error) {
              const reason = error instanceof Error ? error.message : String(error);
              // GitHub keeps no log for some jobs. A check reads the other runs; an import asks for other runs.
              if (!check) throw new Error(`job ${jobId} has no log: ${reason}. ${logAdvice}`);
              unread.push({ id: jobId, reason });
              return "";
            }
          },
          selectedModes,
        ),
      );
    } catch (error) {
      throw new Error(`run ${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (read === 0 && unread.length > 0)
    throw new Error(`none of ${unread.length} job logs could be read: ${unread[0]!.reason}. ${logAdvice}`);
  for (const { id, reason } of unread) console.error(`test-weights: job ${id} has no log: ${reason}`);
  // The command in the issue of the nightly check names no mode, so it refreshes what the check compared and nothing else.
  if (check || selectedModes === modes) {
    const measured = selectedModes.map((mode) => ({ mode, count: observed.filter((run) => run[mode].size > 0).length }));
    for (const { mode, count } of measured.filter(({ count }) => count < neededRuns)) {
      const found = `${count} of the selected runs measured ${mode} suites`;
      console.error(
        check
          ? `::warning title=Test weights not compared::${found}; a comparison needs ${neededRuns}`
          : `test-weights: the ${mode} weights stay as they are: ${found}; a refresh needs ${neededRuns}`,
      );
    }
    selectedModes = measured.filter(({ count }) => count >= neededRuns).map(({ mode }) => mode);
    if (selectedModes.length === 0) throw new Error(`no mode was measured by ${neededRuns} of the selected runs`);
  }
  for (const mode of selectedModes) {
    if (observed.every((run) => run[mode].size === 0))
      throw new Error(`no ${mode} suite times found; refusing to write scripts/test-weights.json`);
  }
  const weights: TestWeights = JSON.parse(readFileSync(new URL("./test-weights.json", import.meta.url), "utf8"));
  const counts = check ? await testShardCounts() : undefined;
  for (const mode of selectedModes) {
    const suites = await discoverTestSuites(join(import.meta.dir, ".."), {
      integration: mode === "integration",
      browser: mode === "browser",
      exclude: mode === "integration" ? "grids" : undefined,
    });
    const times = medianTimes(observed.map((run) => run[mode]));
    const rank = unmeasuredRank(mode === "integration");
    if (counts) {
      const job = mode === "browser" ? "webkit" : mode;
      for (const line of staleShards(job, suites, weights[mode], times, counts[job], rank)) console.log(line);
      continue;
    }
    const cut = new Map<string, number>();
    for (const run of observed) {
      for (const [name, seconds] of run.cut[mode]) cut.set(name, Math.max(cut.get(name) ?? 0, seconds));
    }
    weights[mode] = refreshSuiteWeights(suites, weights[mode], times, cut);
    console.log(`\n${mode}: predicted slowest shard`);
    if (suites.length === 0) {
      console.log("  No suites selected in the current checkout.");
      continue;
    }
    const target = shardTargetMinutes(mode === "browser");
    const smallest = recommendShardCount(suites, weights[mode], target, 1, rank);
    if (smallest === undefined) {
      console.log(`  No fitting matrix; split any suite above ${target} min before adding shards.`);
      continue;
    }
    for (let total = 1; total <= smallest; total += 1) {
      const minutes = Math.max(...planShards(suites, total, weights[mode], rank).map((shard) => shard.seconds)) / 60;
      console.log(`  ${total} shard(s): ${minutes.toFixed(1)} min`);
    }
    console.log(`  Smallest count at or below ${target} min: ${smallest}`);
  }
  if (check) return;
  writeFileSync(new URL("./test-weights.json", import.meta.url), `${JSON.stringify(weights, null, 2)}\n`);
  console.log("\nWrote scripts/test-weights.json");
};

if (import.meta.main) {
  try {
    await run();
  } catch (error) {
    console.error(`test-weights: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
