/**
 * Which tests a CI run needs, and how many shards they fill.
 *
 *   bun scripts/affected-workspaces.ts --event pull_request --queue "" --compare <merge base> <head>
 *   bun scripts/affected-workspaces.ts --event merge_group --queue refs/heads/line/<name> --compare <base of the group> <head>
 *   bun scripts/affected-workspaces.ts --all                                                the full set
 *
 * It prints GitHub step outputs: `workspaces` (`all`, or the selected workspace
 * directories separated by spaces), `unitshards`, `webkitshards`, and
 * `integrationshards` (JSON arrays of shard numbers for the CI matrices), and
 * `browsertests` and `integrationtests` (whether the selection holds such tests).
 *
 * Only a pull request and the merge queue of a line (`line/<name>`) select partially: the workspaces with a changed file,
 * the few suites of others that `keptSuites` in scripts/run-tests.ts names for them, and the root suites under `tests/` and
 * `scripts/`, which run in every selection. No dependency selects anything: the merge queue of `main`, which runs
 * the full set as every other event does, is there to find what a change breaks in the workspaces that use it. In WebKit
 * the nightly run finds it: ci.yml starts no WebKit job in the queue of main.
 *
 * The text editor of `packages/ui` is the one part of a workspace with a selection of its own (`textEditor` in
 * scripts/run-tests.ts): a change to its files alone runs the suites that lead to it, and not the rest of `packages/ui`.
 *
 * They run the full set too when they change
 * - a file outside every workspace: root configuration, the lockfile, `scripts/`, `tests/`, `patches/`, `.github/`, …;
 *   in `scripts/test-weights.json`, each changed line counts for the workspace that it names instead (`retimedWorkspaces`);
 * - a critical path, which `factory.json` on main or in this checkout names; the checkout of a pull request to a line
 *   holds the list of the line, so both lists count, as in scripts/review-lock.ts;
 * - a file of `packages/ui` that runs the tests of every workspace (`testRunnerFiles`);
 * - no file at all, or when the selection fails, for example on a `factory.json` that cannot be read.
 * The label `full-tests` and a pull request from a line to main never get here: the `changes` job then calls `--all`.
 *
 * A release entry (`.changeset/<name>.md`) is text for the next changelog, so it selects nothing.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { criticalGlobs, isCritical } from "./review-lock";
import {
  discoverTestSuites,
  shardTargetMinutes,
  suiteWeight,
  type TestSuite,
  type TestWeights,
  textEditor,
  unmeasuredRank,
} from "./run-tests";
import { recommendShardCount } from "./test-weights";
import committedWeights from "./test-weights.json";
import { workspacePackages, workspaceRoot } from "./workspace";

const weightsFile = "scripts/test-weights.json";

/** Minimum full-set counts preserve the measured headroom; more files or heavier weights add shards automatically. */
export const fullShards = { unit: 15, webkit: 30, integration: 7 } as const;

type Kind = keyof typeof fullShards;

/** Use the runner's measured plan, including its estimate for new suites, without raising its target. */
export const measuredShardCount = (kind: Kind, suites: TestSuite[], weights: TestWeights = committedWeights, minimum = 1): number => {
  if (suites.length === 0) return minimum;
  const table = kind === "webkit" ? weights.browser : weights[kind];
  const target = shardTargetMinutes(kind === "webkit");
  // the runner's estimate for an unmeasured suite (`unmeasuredRank`), so the plan and the run agree
  const rank = unmeasuredRank(kind === "integration");
  // #4906 reserves 15% of aggregate capacity for growth. The existing per-shard
  // target still governs the actual LPT plan, including indivisible heavy suites.
  const capacity = Math.min(
    suites.length,
    Math.ceil(suites.reduce((sum, suite) => sum + suiteWeight(suite.name, table, rank), 0) / (target * 60 * 0.85)),
  );
  const count = recommendShardCount(suites, table, target, Math.max(minimum, capacity), rank);
  if (count === undefined) throw new Error(`${kind}: one suite exceeds the shard target; split it or refresh its measured weight`);
  return Math.max(minimum, count);
};

/** Discover actual files, as the test jobs do, so newly added, unmeasured tests contribute to capacity too. */
export const testShardCounts = async (
  workspaces: string[] | "all" = "all",
  root = workspaceRoot,
  weights: TestWeights = committedWeights,
) => {
  const selected = workspaces === "all" ? undefined : workspaces;
  const [unit, webkit, integration] = await Promise.all([
    discoverTestSuites(root, { integration: false, workspaces: selected }),
    discoverTestSuites(root, { integration: false, browser: true, workspaces: selected }),
    discoverTestSuites(root, { integration: true, exclude: "grids", workspaces: selected }),
  ]);
  return {
    unit: measuredShardCount("unit", unit, weights, workspaces === "all" ? fullShards.unit : 1),
    webkit: measuredShardCount("webkit", webkit, weights, workspaces === "all" ? fullShards.webkit : 1),
    integration: measuredShardCount("integration", integration, weights, workspaces === "all" ? fullShards.integration : 1),
  };
};

/**
 * Helpers of `@k2b/ui` with which every workspace runs its tests, and the files that they import by path, also those in
 * `src/`. A change here is a change to the test runner. What a helper imports by package name is a dependency as any
 * other and selects nothing.
 */
export const testRunnerFiles = new Bun.Glob(
  "packages/ui/{test/{browser,browser-budget,browser-test-limit,browser-warmup*,dom,map-dialog-fixture,ownerless-*,solid-*,ssr-test-plugin,wait-guard},src/v2/testing/settled,src/internal/pending-loads}.{ts,tsx,txt}",
);

const releaseEntry = /^\.changeset\/[^/]+\.md$/;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The seconds of each suite in each section; `undefined` for any other structure, also for a line that stands there twice. */
const weightSections = (content: string): Map<string, Map<string, number>> | undefined => {
  const parsed: unknown = JSON.parse(content);
  if (!isObject(parsed)) return undefined;
  const sections = new Map<string, Map<string, number>>();
  for (const [section, lines] of Object.entries(parsed)) {
    if (!isObject(lines)) return undefined;
    const seconds = new Map<string, number>();
    for (const [suite, value] of Object.entries(lines)) {
      if (typeof value !== "number") return undefined;
      seconds.set(suite, value);
    }
    sections.set(section, seconds);
  }
  // Every string is a key here. Parsing keeps only the last of two equal ones, which would hide a changed line.
  const written = content.match(/"(?:[^"\\]|\\.)*"/g)?.length ?? 0;
  return written === [...sections.values()].reduce((sum, lines) => sum + lines.size, sections.size) ? sections : undefined;
};

/** The content of `scripts/test-weights.json` in the two commits between which the list of changed files lies. */
export type ComparedWeights = { before: string; after: string };

/**
 * The workspaces that the added, changed and removed lines of `scripts/test-weights.json` name before their first space,
 * so a pull request tests what it gives a new time. `all` when a line names no workspace or the structure differs.
 */
const retimedWorkspaces = ({ before, after }: ComparedWeights, dirs: string[], root: string): string[] | "all" => {
  const old = weightSections(before);
  const current = weightSections(after);
  if (!old || !current || old.size !== current.size) return "all";
  const names = new Set<string>();
  for (const [section, lines] of current) {
    const oldLines = old.get(section);
    if (!oldLines) return "all";
    for (const suite of new Set([...oldLines.keys(), ...lines.keys()]))
      if (oldLines.get(suite) !== lines.get(suite)) names.add(suite.split(" ")[0]!);
  }
  const dirOf = new Map<unknown, string>(dirs.map((dir) => [JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")).name, dir]));
  const retimed = [...names].map((name) => dirOf.get(name));
  return retimed.every((dir) => dir !== undefined) ? retimed : "all";
};

/**
 * Whether this event tests only what changed: a pull request, and the merge queue of a line. `queue` is the branch that the
 * queue lands on, which GitHub names in the event (`merge_group.base_ref`). The step of `gate` in ci.yml has the same rule.
 */
export const selectsPartially = (event: string, queue = ""): boolean =>
  event === "pull_request" || (event === "merge_group" && queue.startsWith("refs/heads/line/"));

/**
 * The workspaces that own these changed files, or `all` when a file asks for the full set. `retimed` is what a change of
 * `scripts/test-weights.json` selects beside other files.
 */
export const changedWorkspaces = (
  changed: string[],
  dirs: string[],
  critical: Bun.Glob[],
  retimed: string[] | "all" = "all",
): string[] | "all" => {
  // A name keeps its spaces: trimmed, it could count for another folder.
  const files = changed.filter((line) => line !== "");
  if (files.length === 0) return "all";
  const counted = files.filter((path) => !releaseEntry.test(path));
  const longestFirst = dirs.toSorted((a, b) => b.length - a.length);
  const touched = new Set<string>();
  for (const file of counted) {
    if (file === weightsFile && retimed !== "all" && !isCritical(file, critical) && counted.some((other) => other !== weightsFile)) {
      for (const dir of retimed) touched.add(dir);
      continue;
    }
    const dir = longestFirst.find((candidate) => file.startsWith(`${candidate}/`));
    if (!dir || isCritical(file, critical) || testRunnerFiles.match(file)) return "all";
    touched.add(textEditor.files.match(file) ? textEditor.dir : dir);
  }
  return [...touched].sort();
};

/**
 * The selection for a CI event: only a pull request and the queue of a line select partially; every other event runs the full
 * set. `mainFactory` is the content of `factory.json` on main. Without `weights`, a change of them selects the full set.
 */
export const selectionFor = (
  event: string,
  changed: string[],
  mainFactory: string,
  root = workspaceRoot,
  weights?: ComparedWeights,
  queue?: string,
): string[] | "all" => {
  if (!selectsPartially(event, queue)) return "all";
  const dirs = workspacePackages(root);
  if (dirs.length === 0) throw new Error("No workspace packages found");
  const critical = [
    ...criticalGlobs(mainFactory, "factory.json on main"),
    ...criticalGlobs(readFileSync(join(root, "factory.json"), "utf8"), "factory.json"),
  ];
  return changedWorkspaces(changed, dirs, critical, weights && retimedWorkspaces(weights, dirs, root));
};

/**
 * Plan the actual discovered suites, including new files without weights. Empty
 * modes use a placeholder matrix of one; their job condition skips it entirely.
 */
export const shardsFor = (kind: Kind, suites: TestSuite[], weights: TestWeights = committedWeights): number[] => {
  return Array.from({ length: measuredShardCount(kind, suites, weights) }, (_, index) => index + 1);
};

/** Fixed minimum counts remain available even when both the selection and test discovery fail. */
export const fullSelection = (counts: Record<Kind, number> = fullShards) => ({
  workspaces: "all",
  unitshards: Array.from({ length: counts.unit }, (_, index) => index + 1),
  webkitshards: Array.from({ length: counts.webkit }, (_, index) => index + 1),
  integrationshards: Array.from({ length: counts.integration }, (_, index) => index + 1),
  browsertests: true,
  integrationtests: true,
});

/** Use precisely the runner's discovery and Grids exclusion; never start tests. */
export const selectTests = async (
  event: string,
  changed: string[],
  mainFactory: string,
  root = workspaceRoot,
  weights?: ComparedWeights,
  queue?: string,
) => {
  try {
    const workspaces = selectionFor(event, changed, mainFactory, root, weights, queue);
    if (workspaces === "all") return fullSelection(await testShardCounts("all", root));
    const [unit, webkit, integration] = await Promise.all([
      discoverTestSuites(root, { integration: false, workspaces }),
      workspaces.length > 0 ? discoverTestSuites(root, { integration: false, browser: true, workspaces }) : Promise.resolve([]),
      workspaces.length > 0 ? discoverTestSuites(root, { integration: true, exclude: "grids", workspaces }) : Promise.resolve([]),
    ]);
    return {
      workspaces: workspaces.join(" "),
      unitshards: shardsFor("unit", unit),
      webkitshards: shardsFor("webkit", webkit),
      integrationshards: shardsFor("integration", integration),
      browsertests: webkit.length > 0,
      integrationtests: integration.length > 0,
    };
  } catch (error) {
    console.error(`::warning title=Test selection failed::Running the full test set: ${String(error)}`);
    try {
      return fullSelection(await testShardCounts("all", root));
    } catch (discoveryError) {
      console.error(`::warning title=Full test discovery failed::Using the full minimum matrix: ${String(discoveryError)}`);
      return fullSelection();
    }
  }
};

/** `factory.json` on main as this repository last fetched it. What cannot be read is no list, which selects the full set. */
const mainFactoryJson = () => {
  const { exitCode, stdout } = Bun.spawnSync(["git", "show", "refs/remotes/origin/main:factory.json"], { stderr: "inherit" });
  return exitCode === 0 ? stdout.toString() : "";
};

/**
 * What a pull request or a queue entry changes between its base and its head: the files, and the weights when they are one of them. The
 * list and the contents come from this one pair of commits. Without a file the answer is the full set.
 */
const changeBetween = (base: string, head: string): { changed: string[]; weights?: ComparedWeights } => {
  const git = (...args: string[]) => {
    const { exitCode, stdout } = Bun.spawnSync(["git", "-c", "core.quotePath=false", ...args], { stderr: "inherit" });
    return exitCode === 0 ? stdout.toString() : undefined;
  };
  // From a commit that the head does not contain, such as the tip of main, the same line on both sides would be no change.
  const contained = git("merge-base", "--is-ancestor", base, head) !== undefined;
  // A moved file counts at its old and its new path.
  const changed = contained ? git("diff", "--name-only", "--no-renames", base, head, "--")?.split("\n") : undefined;
  if (!changed) {
    console.error("::warning title=Commits not compared::The base is missing or not part of the head, so every test runs");
    return { changed: [] };
  }
  if (!changed.includes(weightsFile)) return { changed };
  const before = git("show", `${base}:${weightsFile}`);
  const after = git("show", `${head}:${weightsFile}`);
  if (before !== undefined && after !== undefined) return { changed, weights: { before, after } };
  console.error(`::warning title=Test weights not compared::${weightsFile} cannot be read in both commits, so every test runs`);
  return { changed };
};

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const [option, event = "", queueOption, queue = "", compare, base = "", head = ""] = args;
  const all = args.length === 1 && option === "--all";
  if (!all && !(args.length === 7 && option === "--event" && queueOption === "--queue" && compare === "--compare")) {
    console.log(
      "usage: bun scripts/affected-workspaces.ts --event <github.event_name> --queue <merge_group.base_ref or ''> --compare <base> <head>\n       bun scripts/affected-workspaces.ts --all",
    );
    process.exit(args.includes("--help") ? 0 : 2);
  }
  const partial = selectsPartially(event, queue);
  const { changed, weights } = partial ? changeBetween(base, head) : { changed: [] };
  const selection = await selectTests(
    all ? "workflow_dispatch" : event,
    changed,
    partial ? mainFactoryJson() : "",
    workspaceRoot,
    weights,
    queue,
  );
  for (const [key, value] of Object.entries(selection)) console.log(`${key}=${Array.isArray(value) ? JSON.stringify(value) : value}`);
}
