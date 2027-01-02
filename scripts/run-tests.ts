/**
 * Workspace test runner.
 *
 *   bun run test                    every suite (integration files skip without CLOUD_TEST_*)
 *   bun run test --integration      bootstrap the CLOUD_TEST_ database, then only files that import scripts/fixtures/test-infra
 *   bun run test --browser          only non-integration files that start a browser through packages/ui/test/browser
 *   bun run test --filter gateway   suites whose name or path contains "gateway" (repeat for a union); a filter
 *                                   without a suite of the selected kind ends the run before the first test
 *   bun run test --exclude grids    everything except suites matching "grids"
 *   bun run test --workspaces "apps/cloud/services/mail apps/cloud/services/chat"
 *                                   only these workspace directories, the suites that `keptSuites` names for them, and the
 *                                   workspace root suites; `all` selects every suite. `packages/ui/src/text-editor` stands
 *                                   for the text editor alone: every suite with a test that leads to it (`textEditor`)
 *   bun run test --shard 2/4        slice balanced by measured suite time in scripts/test-weights.json
 *   bun run test --list             print the selected suite names without running or connecting
 *   bun run test --max-minutes 20   fail the run when it takes longer than 20 minutes, even when every suite passed
 *
 * Browser behavior tests (`*.behavior.test.{ts,tsx}`) belong to this runner:
 * each workspace gets one extra suite that runs them with browser conditions
 * and the Solid DOM preload, started from the repository root so a package's
 * own server-rendering preload in `bunfig.toml` does not apply. Package `test`
 * scripts and the default package run leave those files out.
 *
 * `bun run test` starts this runner with `--no-env-file` and passes the flag to
 * every process it spawns through `BUN_OPTIONS`, so no test reads a checkout's
 * `.env`: tests see the same configuration as in CI and worktrees, not the
 * development stack's `APP_URL`, secrets, or origins.
 *
 * Every `bun test` this runner spawns loads `scripts/fixtures/test-infra.ts`
 * first. Package-owned `test` scripts receive it through `BUN_OPTIONS`. The
 * runtime aliases for `CLOUD_TEST_*` are exported into every child before Bun
 * starts because Bun's default `redis` handle reads `REDIS_URL` at startup,
 * ahead of any preload.
 *
 * `--browser` runs the Playwright tests alone, for example in another engine:
 * `TEST_BROWSER=webkit bun run test --browser` (see `packages/ui/test/browser.ts`).
 * Each file runs in a process of its own, a behavior test with the browser
 * conditions and preload above. The run fails when it selects no file, and it
 * uses the existing `packages/ui/dist` without building it.
 *
 * With `CLOUD_TEST_NATS_SERVERS` set, the runner first deletes the test Sync
 * namespaces that killed test processes left on the broker
 * (`scripts/fixtures/test-sync.ts`).
 */
import { dlopen, FFIType } from "bun:ffi";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { slowTestMs } from "../packages/ui/test/browser-budget";
import { describeDatabaseActivity } from "./fixtures/database-activity";
import { closeMigratedDatabaseTemplate, integrationSchemaHash, retainMigratedDatabaseTemplate } from "./fixtures/test-database-template";
import { applyTestRuntimeEnv, dotenvLeak, hasIntegrationTarget, noEnvFile, readTestTarget } from "./fixtures/test-infra-env";
import { runUnderHeavyLock } from "./heavy-lock";
import committedWeights from "./test-weights.json";
import { workspacePackages } from "./workspace";

type PackageJson = {
  name?: string;
  scripts?: Record<string, string>;
  workspaces?: { packages?: string[] };
};

export type TestSuite = {
  name: string;
  cwd: string;
  command: string[];
};

export type TestWeights = {
  browser: Record<string, number>;
  unit: Record<string, number>;
  integration: Record<string, number>;
};

export type Options = {
  integration: boolean;
  browser?: boolean;
  list?: boolean;
  filters?: string[];
  exclude?: string;
  /** What to test, from scripts/affected-workspaces.ts: workspace directories with their `keptSuites`, and `textEditor.dir`. */
  workspaces?: string[];
  shard?: { index: number; total: number };
  maxMinutes?: number;
};

/**
 * Suites of other workspaces that a selection with this workspace also runs. Between 17 and 31 December 2026, each of
 * them was red in at least three pull requests that had not changed its own workspace, until a commit changed the
 * product or the test. It is listed for the shared workspaces that these pull requests had changed (#7553). The
 * full set in the merge queue is there to find what a change breaks in other suites.
 */
export const keptSuites: Record<string, readonly string[]> = {
  "packages/ui": [
    "@k2b/cloud distribution",
    "@k2b/cloud ssr",
    "@k2b/cloud ssr-shell",
    "@k2b/cloud-app-chat src/frontend/chat-switch.browser.test.ts",
    "@k2b/cloud-app-core admin",
    "@k2b/cloud-app-core admin-ai",
    "@k2b/cloud-app-core admin-code",
    "@k2b/cloud-app-filesv2 frontend",
    "@k2b/cloud-app-notebooks rest",
    "@k2b/cloud-app-spaces rest",
  ],
  "packages/cloud": [
    "@k2b/cloud-app-assistant src/chat-code/service.integration.test.ts",
    "@k2b/cloud-app-chat src/frontend/chat-switch.browser.test.ts",
    "@k2b/cloud-app-core admin",
    "@k2b/cloud-app-core admin-ai",
    "@k2b/cloud-app-core admin-code",
  ],
  "apps/cloud/services/core": ["@k2b/cloud-app-assistant src/chat-code/service.integration.test.ts"],
};

/**
 * The text editor of `@k2b/ui`: the one part of a package that is selected without the rest of it (#7842). With it run the
 * suites of every workspace that have a test which leads to the editor (`leadsTo`), so a new test counts without a list.
 * scripts/affected-workspaces.test.ts holds the border between the part and the rest of the package.
 */
export const textEditor = {
  /** Its name among the selected workspaces. */
  dir: "packages/ui/src/text-editor",
  files: new Bun.Glob("packages/ui/{src/text-editor/**,src/styles/text-editor.css,test/text-editor-*}"),
  /** An import or a path of these files, or a class that only the editor draws. */
  mention: /@k2b\/ui\/text-editor|\btext-editor(?:\/\w|\.css)|\bk2b-(?:ste|text-editor)\b/,
};

const ignoredTestPaths = ["node_modules/", "dist/", "build/", "_ssr/"];
const testFiles = new Bun.Glob("**/*.{test,spec}.{ts,tsx,js,jsx}");
/** How the runner recognizes an integration file; the `integration-discovery` rule holds test files to it. */
export const integrationImport = /scripts\/fixtures\/test-infra/;
const browserImport = /\/test\/browser["']/;
/** A fresh WebKit needs seconds for this, so this budget only catches an engine that hangs; a suite's own limits stay untouched. */
const browserWarmupMs = 120_000;
/** Browser behavior tests, which this runner runs with browser conditions and the Solid DOM preload. */
export const behaviorTest = /\.behavior\.test\.tsx?$/;
/** Leaves browser behavior tests out of a package's own `bun test` run; the runner runs them in browser mode. */
export const behaviorIgnore = "--path-ignore-patterns=**/*.behavior.test.*";

/** The prediction a CI shard is planned to; the time between this and its budget is the margin for slow runners. */
export const shardTargetMinutes = (browser?: boolean): number => (browser ? 11 : 15);

/** The stored-weight planning cap; observed time above it gets a warning because runners vary. */
export const unitSuiteCapSeconds = 0.9 * shardTargetMinutes() * 60;

export const unitSuiteTimeNotice = (name: string, seconds: number): string | undefined =>
  seconds > unitSuiteCapSeconds
    ? `::warning title=Unit test suite above its size cap::${name} took ${seconds.toFixed(1)} s, over the ${unitSuiteCapSeconds} s unit-suite cap; split it into test:part:* scripts and refresh scripts/test-weights.json from CI measurements`
    : undefined;

/** How far a suite may run over its committed weight before its shard names it: #4386 hid 1.44x (693 s, 1000 s). */
export const suiteDrift = 1.2;

/** A suite well above its measured weight or the estimate for an unmeasured one can overload an otherwise balanced shard. */
export const suiteTimeNotice = (name: string, seconds: number, weight: number, measured = true): string | undefined => {
  if (seconds <= weight * suiteDrift) return undefined;
  const source = measured ? `its ${weight} s in scripts/test-weights.json` : `the ${weight} s estimate for this unmeasured suite`;
  return `::warning title=Test suite above its weight::${name} took ${seconds.toFixed(1)} s, ${(seconds / weight).toFixed(2)}x ${source}; refresh it with \`bun scripts/test-weights.ts --run <id>\` or split it`;
};

/** A suite's observed time next to its planned weight. */
export type SuitePace = { name: string; seconds: number; weight: number };

const pace = ({ seconds, weight }: Pick<SuitePace, "seconds" | "weight">) => `${(seconds / weight).toFixed(2)}x`;

/**
 * How far a shard over its budget ran over its planned weights, so a slow runner reads apart from one heavy suite
 * without the log (#5637): on a slow runner nearly every suite is several times its weight, so the median is too;
 * a heavy suite leaves the median near 1x and stands out as the slowest.
 */
export const shardPaceNotice = (label: string, finished: readonly SuitePace[], running?: SuitePace): string => {
  const parts: string[] = [];
  if (finished.length) {
    const seconds = finished.reduce((sum, suite) => sum + suite.seconds, 0);
    const weight = finished.reduce((sum, suite) => sum + suite.weight, 0);
    const sorted = finished.toSorted((a, b) => a.seconds / a.weight - b.seconds / b.weight);
    const median = sorted[Math.ceil(sorted.length / 2) - 1]!;
    const slowest = sorted.at(-1)!;
    parts.push(
      `${finished.length} finished suite(s) took ${pace({ seconds, weight })} their weights (${seconds.toFixed(0)} s for ${weight.toFixed(0)} s), median ${pace(median)}, slowest ${slowest.name} at ${pace(slowest)}`,
    );
  } else parts.push("no suite finished");
  if (running) parts.push(`${running.name} had run ${running.seconds.toFixed(0)} s of its ${running.weight} s weight`);
  return `::notice title=Test shard pace against its weights::${label}: ${parts.join("; ")}. A median far above 1x points at a slow runner; a median near 1x at the slowest suite.`;
};

/** A shard over its budget fails; one above the target stays green and asks for fresh weights before it fails. */
export const shardTimeNotice = (label: string, minutes: number, maxMinutes: number | undefined, browser?: boolean): string | undefined => {
  if (maxMinutes === undefined) return undefined;
  const refresh = "refresh scripts/test-weights.json with `bun scripts/test-weights.ts --run <id>` or add a shard";
  if (minutes > maxMinutes)
    return `::error title=Test shard over its time limit::${label} took ${minutes.toFixed(1)} min, over its ${maxMinutes}-min limit; ${refresh}`;
  const target = shardTargetMinutes(browser);
  if (minutes > target)
    return `::warning title=Test shard above its target::${label} took ${minutes.toFixed(1)} min, above the ${target}-min target and close to its ${maxMinutes}-min limit; ${refresh}`;
  return undefined;
};

/** Package scripts that split its unit suite for CI shards. */
export const testPartPrefix = "test:part:";

const readPackageJson = (path: string): PackageJson => JSON.parse(readFileSync(path, "utf8")) as PackageJson;

/** A package script that prints the files its `test:integration` script runs; that script then also runs one given file. */
export const integrationListScript = "test:integration:list";

/** The files a package's own integration script runs, relative to `cwd`, without starting infrastructure. */
export const listOwnedIntegrationFiles = (cwd: string): string[] => {
  const listed = Bun.spawnSync(["bun", "--no-env-file", "run", integrationListScript], { cwd, stdout: "pipe", stderr: "pipe" });
  if (listed.exitCode !== 0) throw new Error(`${integrationListScript} failed in ${cwd}: ${listed.stderr.toString().trim()}`);
  const files = listed.stdout
    .toString()
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((path) => relative(cwd, resolve(cwd, path.trim())));
  if (files.length === 0) throw new Error(`${integrationListScript} listed no file in ${cwd}`);
  return files;
};

/** Test files of one workspace, relative to `cwd`, as this runner discovers them. */
export const listTestFiles = async (cwd: string): Promise<string[]> => {
  const out: string[] = [];
  for await (const path of testFiles.scan({ cwd, onlyFiles: true })) {
    if (!ignoredTestPaths.some((prefix) => path.startsWith(prefix))) out.push(path);
  }
  return out.sort();
};

/** Test files that gate themselves on `CLOUD_TEST_*` infrastructure. */
export const listIntegrationFiles = async (cwd: string): Promise<string[]> =>
  (await listTestFiles(cwd)).filter((path) => integrationImport.test(readFileSync(join(cwd, path), "utf8")));

/** Test files that start a browser through `packages/ui/test/browser.ts` and need no `CLOUD_TEST_*` infrastructure. */
export const listBrowserFiles = async (cwd: string): Promise<string[]> =>
  (await listTestFiles(cwd)).filter((path) => {
    const source = readFileSync(join(cwd, path), "utf8");
    return browserImport.test(source) && !integrationImport.test(source);
  });

export const discoverTestSuites = async (workspaceRoot: string, options: Options = { integration: false }): Promise<TestSuite[]> => {
  const preload = ["--preload", join(workspaceRoot, "scripts", "fixtures", "test-infra.ts")];
  const browser = ["--isolate", "--conditions=browser", "--preload", join(workspaceRoot, "packages", "ui", "test", "solid-dom-preload.ts")];
  // Integration files migrate schemas and wait on brokers in their hooks, and a browser test takes many steps through real
  // pages. Bun's 5 s is too short for both on a slow runner. In every other run, packages/ui/test/browser-test-limit.ts
  // gives a browser test the same limit.
  const slowTimeout = ["--timeout", String(slowTestMs)];
  const suites: TestSuite[] = [];
  const workspaces = workspacePackages(workspaceRoot);

  const behaviorCommand = (paths: string[]) => ["bun", "--no-env-file", `--cwd=${workspaceRoot}`, "test", ...preload, ...browser, ...paths];

  const add = async (
    name: string,
    cwd: string,
    packageCommand: string[] | null,
    integrationCommand: string[] | null,
    parts: string[] = [],
    listsIntegrationFiles = false,
  ) => {
    // A workspace inside this folder, such as `tests/fixtures/ui-ssr`, has suites of its own.
    const inner = workspaces.map((dir) => relative(cwd, join(workspaceRoot, dir))).filter((dir) => dir && !dir.startsWith(".."));
    const own = (paths: string[]) => paths.filter((path) => !inner.some((dir) => path.startsWith(`${dir}/`)));
    if (options.browser) {
      for (const file of own(await listBrowserFiles(cwd))) {
        const command = behaviorTest.test(file)
          ? behaviorCommand([...slowTimeout, join(cwd, file)])
          : ["bun", "test", ...preload, ...slowTimeout, file];
        suites.push({ name: `${name} ${file}`, cwd, command });
      }
      return;
    }
    if (options.integration) {
      // A package that owns its integration preload (private database, isolation) runs its own script.
      // When the package also lists its files, each file runs through that script as a suite of its own,
      // so shards can balance a large package by its measured file times.
      if (integrationCommand && listsIntegrationFiles) {
        for (const file of listOwnedIntegrationFiles(cwd))
          suites.push({ name: `${name} ${file}`, cwd, command: [...integrationCommand, file] });
        return;
      }
      if (integrationCommand) {
        suites.push({ name, cwd, command: integrationCommand });
        return;
      }
      // Bun's default sql/redis handles and the process-wide Sync binding are shared by every file in
      // one process, so each integration file runs in a process of its own.
      for (const file of own(await listIntegrationFiles(cwd))) {
        suites.push({ name: `${name} ${file}`, cwd, command: ["bun", "test", ...preload, ...slowTimeout, file] });
      }
      return;
    }
    const files = own(await listTestFiles(cwd));
    const behavior = files.filter((path) => behaviorTest.test(path));
    // A package too slow for one shard names its parts; together they run what its `test` script runs.
    if (parts.length > 0) {
      for (const part of parts) suites.push({ name: `${name} ${part.slice(testPartPrefix.length)}`, cwd, command: ["bun", "run", part] });
    } else if (packageCommand) suites.push({ name, cwd, command: packageCommand });
    else if (files.length > behavior.length) {
      const innerIgnore = inner.map((dir) => `--path-ignore-patterns=${dir}/**`);
      suites.push({ name, cwd, command: ["bun", "test", ...preload, behaviorIgnore, ...innerIgnore] });
    }
    if (behavior.length > 0) {
      suites.push({ name: `${name} behavior`, cwd, command: behaviorCommand(behavior.map((path) => join(cwd, path))) });
    }
  };

  for (const workspace of workspaces) {
    const cwd = join(workspaceRoot, workspace);
    const pkg = readPackageJson(join(cwd, "package.json"));
    await add(
      pkg.name ?? workspace,
      cwd,
      pkg.scripts?.test ? ["bun", "run", "test"] : null,
      pkg.scripts?.["test:integration"] ? ["bun", "run", "test:integration"] : null,
      Object.keys(pkg.scripts ?? {}).filter((script) => script.startsWith(testPartPrefix)),
      Boolean(pkg.scripts?.[integrationListScript]),
    );
  }
  await add("workspace root tests", join(workspaceRoot, "tests"), null, null);
  await add("workspace root scripts", join(workspaceRoot, "scripts"), null, null);

  const unmatched = (options.filters ?? []).filter((needle) => !suites.some((suite) => suiteMatches(suite, needle, workspaceRoot)));
  if (unmatched.length > 0) throw new UnmatchedFilterError(await unmatchedFilterMessage(workspaceRoot, options, unmatched, suites));

  return selectSuites(suites, options, workspaceRoot);
};

/**
 * Where an unmeasured suite stands among its table's measurements. Integration suites count at the 90th percentile: a
 * new one is planned as one of the slow ones until CI has measured it, so it cannot push a shard past its budget
 * unnoticed (#5464), and still needs no configuration. Unit and WebKit files keep the median; their measured counts
 * already reserve headroom for growth (#4906), and the 90th percentile would add twelve WebKit shards for today's
 * unmeasured files.
 */
export const unmeasuredRank = (integration: boolean): number => (integration ? 0.9 : 0.5);

/** The middle value; of an even number of values the mean of the middle two. */
export const median = (values: readonly number[]): number => {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : sorted[middle - 1]! / 2 + sorted[middle]! / 2;
};

/** Unknown or invalid weights use the table's median, or at another `rank` its nearest-rank percentile. */
export const suiteWeight = (name: string, table: Record<string, number>, rank = 0.5): number => {
  const valid = (value: number): boolean => Number.isFinite(value) && value >= 0;
  const weight = table[name];
  if (weight !== undefined && valid(weight)) return weight;
  const values = Object.values(table)
    .filter(valid)
    .sort((a, b) => a - b);
  if (values.length === 0) return 1;
  return rank === 0.5 ? median(values) : values[Math.max(0, Math.ceil(values.length * rank) - 1)]!;
};

/** The suites of a shard without a measured weight, as one notice in the job's log. */
export const unmeasuredNotice = (names: readonly string[], table: Record<string, number>, rank = 0.5): string | undefined => {
  const unmeasured = names.filter((name) => !Object.hasOwn(table, name));
  if (unmeasured.length === 0) return undefined;
  return `::notice title=Unmeasured test suites::${unmeasured.length} suite(s) planned at the ${suiteWeight("", table, rank)} s estimate until measured: ${unmeasured.join(", ")}; refresh scripts/test-weights.json with \`bun scripts/test-weights.ts --run <id>\``;
};

/** Longest processing time first, with stable membership and discovery order inside each shard. */
export const planShards = (
  suites: TestSuite[],
  total: number,
  table: Record<string, number>,
  rank = 0.5,
): { suites: TestSuite[]; seconds: number }[] => {
  const shards: { suites: TestSuite[]; seconds: number }[] = Array.from({ length: total }, () => ({ suites: [], seconds: 0 }));
  const assignments: number[] = [];
  const counts = Array.from({ length: total }, () => 0);
  const weighted = suites.map((suite, position) => ({ suite, position, seconds: suiteWeight(suite.name, table, rank) }));
  weighted.sort((a, b) => b.seconds - a.seconds || (a.suite.name < b.suite.name ? -1 : a.suite.name > b.suite.name ? 1 : 0));
  for (const entry of weighted) {
    let target = 0;
    for (let index = 1; index < shards.length; index += 1) {
      if (
        shards[index]!.seconds < shards[target]!.seconds ||
        (shards[index]!.seconds === shards[target]!.seconds && counts[index]! < counts[target]!)
      )
        target = index;
    }
    assignments[entry.position] = target;
    shards[target]!.seconds += entry.seconds;
    counts[target]! += 1;
  }
  for (const [position, suite] of suites.entries()) shards[assignments[position]!]!.suites.push(suite);
  return shards;
};

const suiteMatches = (suite: TestSuite, needle: string, workspaceRoot: string): boolean =>
  suite.name.includes(needle) || relative(workspaceRoot, suite.cwd).includes(needle);

/** A `--filter` without a suite, so a mistyped name never ends as a passed run (#6672). */
export class UnmatchedFilterError extends Error {}

/** Edits, a swap of neighbors counting as one, between `needle` and the closest part of `text`. */
const distanceWithin = (needle: string, text: string): number => {
  let before: number[] = [];
  let row = Array.from({ length: needle.length + 1 }, (_, i) => i);
  let best = needle.length;
  for (let j = 0; j < text.length; j += 1) {
    const next = [0];
    for (let i = 1; i <= needle.length; i += 1) {
      next[i] = Math.min(next[i - 1]! + 1, row[i]! + 1, row[i - 1]! + (needle[i - 1] === text[j] ? 0 : 1));
      if (i > 1 && j > 0 && needle[i - 1] === text[j - 1] && needle[i - 2] === text[j]) next[i] = Math.min(next[i]!, before[i - 2]! + 1);
    }
    before = row;
    row = next;
    best = Math.min(best, row[needle.length]!);
  }
  return best;
};

/** All folders when they fit on a line, otherwise the names most like `needle`, also by its last path segment. */
const namesFor = (needle: string, suites: TestSuite[], workspaceRoot: string): string => {
  const dirs = [...new Set(suites.map((suite) => relative(workspaceRoot, suite.cwd)))];
  if (dirs.length <= 8) return `Names: ${dirs.join(", ")}`;
  // A suite name is a package name, followed by a part, "behavior" or a test file.
  const words = suites.flatMap((suite) => suite.name.split(" ").filter((word) => word.startsWith("@") || word.includes(".")));
  const last = basename(needle);
  const closest = [...new Set([...dirs, ...words])]
    .map((name) => ({
      name,
      edits: Math.min(distanceWithin(needle, name), distanceWithin(last, basename(name))),
      extra: Math.abs(basename(name).length - last.length),
    }))
    .sort((a, b) => a.edits - b.edits || a.extra - b.extra || a.name.localeCompare(b.name))
    .slice(0, 5);
  return `Closest: ${closest.map(({ name }) => name).join(", ")}`;
};

/** One line per filter, telling a name that has no test of the selected kind apart from one that does not exist. */
const unmatchedFilterMessage = async (
  workspaceRoot: string,
  options: Options,
  unmatched: string[],
  suites: TestSuite[],
): Promise<string> => {
  const kind = options.browser ? "browser" : options.integration ? "integration" : "unit";
  // A workspace or root folder exists even when it has no test at all.
  const folders: TestSuite[] = [...workspacePackages(workspaceRoot), "tests", "scripts"].map((dir) => {
    const manifest = join(workspaceRoot, dir, "package.json");
    return { name: (existsSync(manifest) && readPackageJson(manifest).name) || dir, cwd: join(workspaceRoot, dir), command: [] };
  });
  const others: { kind: string; suites: TestSuite[] }[] = [];
  for (const other of [
    { kind: "unit", options: { integration: false } },
    { kind: "integration", options: { integration: true } },
    { kind: "browser", options: { integration: false, browser: true } },
  ]) {
    if (other.kind !== kind) others.push({ kind: other.kind, suites: await discoverTestSuites(workspaceRoot, other.options) });
  }
  const lines = unmatched.map((needle) => {
    const matching = (list: TestSuite[]) => list.some((suite) => suiteMatches(suite, needle, workspaceRoot));
    const found = others.filter((other) => matching(other.suites)).map((other) => other.kind);
    if (found.length === 0 && !matching(folders))
      return `  "${needle}": no name or path contains it. ${namesFor(needle, suites, workspaceRoot)}`;
    const elsewhere = found.length > 0 ? ` It has ${found.join(" and ")} tests.` : "";
    return `  "${needle}": exists, but has no ${kind} test.${elsewhere}`;
  });
  if (kind === "unit") lines.push("  Without --integration or --browser a filter names a package or folder, not a test file.");
  return [`No test ran: --filter matched no ${kind} test.`, ...lines].join("\n");
};

/** The code of a source: without lines of comment, which name files too, and without type imports, which load nothing. */
const codeOf = (file: string): string =>
  readFileSync(file, "utf8")
    .replace(/^\s*(?:\/\/|\/?\*).*$/gm, "")
    .replace(/\b(?:import|export) type [^;"'`]*?from\s*["'][^"']+["']/g, "");

/** What a source names with a quoted relative path: an import, or a file that a test bundles or reads. */
export const namedPaths = (file: string): string[] =>
  [...readFileSync(file, "utf8").matchAll(/(["'`])(\.\.?\/[^"'`\n]+)\1/g)].map((match) => resolve(dirname(file), match[2]!));

type EntryPoints = string | null | { [key: string]: EntryPoints };
type Manifest = { name?: string; exports?: EntryPoints; imports?: EntryPoints };

/**
 * Whether a source of this repository leads to one that `mention` matches, through any number of files. It reads the text
 * alone, because CI selects the tests before it installs anything. It follows each quoted relative path, the alias `@/`, a
 * workspace by its package name, and the name of a TypeScript file beside the source or from the root of its workspace, as a
 * test names the page that it bundles. It does not follow a built file, nor a script of this folder, which knows every test.
 */
export const leadsTo = (root: string, mention: RegExp): ((file: string) => boolean) => {
  const workspaces = workspacePackages(root).map((dir) => ({
    dir: join(root, dir),
    manifest: JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")) as Manifest,
  }));
  const source = (path: string): string[] =>
    [path, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`, `${path}/index.tsx`]
      .filter((file) => /\.tsx?$/.test(file) && !file.includes("/dist/") && !file.startsWith(join(root, "scripts/")) && existsSync(file))
      .slice(0, 1);
  /** Every file that an entry of `exports` or `imports` gives under some condition, `*` filled in. */
  const entry = (points: EntryPoints | undefined, key: string): string[] => {
    const table = typeof points === "string" ? { ".": points } : (points ?? {});
    const files = (value: EntryPoints): string[] => (typeof value === "string" ? [value] : Object.values(value ?? {}).flatMap(files));
    return Object.entries(table).flatMap(([name, value]) => {
      const [start = "", end] = name.split("*");
      if (end === undefined) return name === key ? files(value) : [];
      if (!key.startsWith(start) || !key.endsWith(end) || key.length < start.length + end.length) return [];
      return files(value).map((file) => file.replaceAll("*", key.slice(start.length, key.length - end.length)));
    });
  };
  const named = (file: string, code: string): string[] => {
    const own = workspaces.find(({ dir }) => file.startsWith(`${dir}/`));
    return [...code.matchAll(/(["'`])([^"'`\s]+)\1/g)].flatMap(([, , name = ""]) => {
      if (/^\.\.?\//.test(name)) return source(resolve(dirname(file), name));
      if (name.startsWith("@/")) return own ? source(join(own.dir, "src", name.slice(2))) : [];
      if (name.startsWith("#")) return own ? entry(own.manifest.imports, name).flatMap((path) => source(join(own.dir, path))) : [];
      const target = workspaces.find(({ manifest }) => manifest.name && `${name}/`.startsWith(`${manifest.name}/`));
      if (target)
        return entry(target.manifest.exports, `.${name.slice(target.manifest.name!.length)}`).flatMap((path) =>
          source(join(target.dir, path)),
        );
      return /\.tsx?$/.test(name) ? [...source(resolve(dirname(file), name)), ...(own ? source(join(own.dir, name)) : [])] : [];
    });
  };
  const known = new Map<string, boolean>();
  return (start) => {
    const from = new Map<string, string | undefined>([[start, undefined]]);
    for (const file of from.keys()) {
      const answer = known.get(file);
      if (answer === false) continue;
      const code = answer ? "" : codeOf(file);
      if (answer || mention.test(code)) {
        for (let step: string | undefined = file; step; step = from.get(step)) known.set(step, true);
        return true;
      }
      for (const next of named(file, code)) if (!from.has(next)) from.set(next, file);
    }
    for (const file of from.keys()) known.set(file, false);
    return false;
  };
};

/** The test files that a suite runs: those that its command names, or what `bun test` finds in the script of the package. */
export const suiteTestFiles = ({ cwd, command }: TestSuite): string[] => {
  const given = command.filter((word) => testFiles.match(word) && !word.startsWith("-"));
  if (given.length > 0) return given.map((file) => resolve(cwd, file));
  const script = command[1] === "run" ? readPackageJson(join(cwd, "package.json")).scripts?.[command[2]!] : command.join(" ");
  const files = [...testFiles.scanSync({ cwd, onlyFiles: true })].filter(
    (path) => !ignoredTestPaths.some((prefix) => path.startsWith(prefix)),
  );
  const starts = (script ?? "").split("&&").flatMap((part) => {
    const words = [...part.replaceAll("--path-ignore-patterns=", "--path-ignore-patterns ").matchAll(/'([^']*)'|(\S+)/g)].map(
      (match) => match[1] ?? match[2]!,
    );
    const at = words.indexOf("test");
    return words[0] === "bun" && at > 0 && words.slice(1, at).every((word) => word.startsWith("-")) ? [{ words, at }] : [];
  });
  // A script that starts its tests in another way may run any of them.
  if (starts.length === 0) return files.map((file) => join(cwd, file));
  return starts.flatMap(({ words, at }) => {
    const base = resolve(cwd, words.find((word) => word.startsWith("--cwd="))?.slice("--cwd=".length) ?? ".");
    const ignored: Bun.Glob[] = [];
    const named: string[] = [];
    for (let index = at + 1; index < words.length; index += 1) {
      const word = words[index]!;
      if (word === "--path-ignore-patterns") ignored.push(new Bun.Glob(words[++index]!));
      else if (word === "--preload") index += 1;
      else if (!word.startsWith("-")) named.push(word);
    }
    return files
      .map((file) => join(cwd, file))
      .filter((file) => {
        // Bun leaves out a folder that matches an ignore pattern, with everything in it.
        const names = relative(base, file).split("/");
        const ways = names.map((_, index) => names.slice(0, index + 1).join("/"));
        if (ways.some((way) => ignored.some((glob) => glob.match(way)))) return false;
        // A word with "./" is a file or a folder, every other one a part of the path.
        return (
          named.length === 0 || named.some((word) => (word.startsWith("./") ? ways.includes(join(word)) : ways.at(-1)!.includes(word)))
        );
      });
  });
};

export const selectSuites = (
  suites: TestSuite[],
  options: Options,
  workspaceRoot: string,
  weights: TestWeights = committedWeights,
): TestSuite[] => {
  let selected = suites;
  const filters = options.filters;
  if (filters?.length) {
    selected = selected.filter((suite) => filters.some((needle) => suiteMatches(suite, needle, workspaceRoot)));
  }
  if (options.exclude) {
    const needle = options.exclude;
    selected = selected.filter((suite) => !suiteMatches(suite, needle, workspaceRoot));
  }
  const workspaces = options.workspaces;
  if (workspaces) {
    const kept = workspaces.flatMap((dir) => keptSuites[dir] ?? []);
    const showsEditor = workspaces.includes(textEditor.dir) ? leadsTo(workspaceRoot, textEditor.mention) : undefined;
    selected = selected.filter((suite) => {
      const dir = relative(workspaceRoot, suite.cwd);
      if (dir === "tests" || dir === "scripts" || workspaces.includes(dir) || kept.includes(suite.name)) return true;
      if (!showsEditor) return false;
      return suiteTestFiles(suite).some((file) => textEditor.files.match(relative(workspaceRoot, file)) || showsEditor(file));
    });
  }
  if (options.shard) {
    const { index, total } = options.shard;
    selected = planShards(
      selected,
      total,
      options.integration ? weights.integration : options.browser ? weights.browser : weights.unit,
      unmeasuredRank(options.integration),
    )[index - 1]!.suites;
  }
  return selected;
};

export const parseArgs = (argv: string[]): Options => {
  const options: Options = { integration: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--integration") options.integration = true;
    else if (arg === "--browser") options.browser = true;
    else if (arg === "--list") options.list = true;
    else if (arg === "--filter") {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) throw new Error("--filter expects a workspace substring");
      options.filters ??= [];
      options.filters.push(value);
    } else if (arg === "--exclude") options.exclude = argv[++i];
    else if (arg === "--workspaces") {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--"))
        throw new Error('--workspaces expects "all" or workspace directories separated by spaces');
      const dirs = value.split(" ").filter(Boolean);
      if (!dirs.includes("all")) options.workspaces = dirs;
    } else if (arg === "--shard") {
      const match = /^(\d+)\/(\d+)$/.exec(argv[++i] ?? "");
      const index = Number(match?.[1]);
      const total = Number(match?.[2]);
      if (!match || index < 1 || index > total) throw new Error(`--shard expects i/n with 1 <= i <= n, got "${argv[i]}"`);
      options.shard = { index, total };
    } else if (arg === "--max-minutes") {
      const value = argv[++i];
      const minutes = Number(value);
      if (!Number.isFinite(minutes) || minutes <= 0) {
        throw new Error(`--max-minutes expects a positive number of minutes, got "${value}"`);
      }
      options.maxMinutes = minutes;
    } else throw new Error(`unknown argument "${arg}"`);
  }
  return options;
};

/** How long a stopped suite's descendants get to exit after SIGKILL, and how often that is checked. */
const descendantExitMs = 2_000;
const descendantPollMs = 25;

/**
 * A suite runs in a session of its own. Processes still in that session after the suite exited inherited its output,
 * and GitHub ends a step only when that output closes: one such process kept a unit shard running until the job
 * timeout, although the runner had finished within its budget (#4748). Name them, so the leaking test can be found,
 * and stop them. Where `ps` cannot list sessions, nothing is checked.
 */
export const stopLeftovers = (suite: string, session: number): number[] => {
  const listed = Bun.spawnSync(["ps", "-eo", "pid=,sid=,stat=,args="], { stdout: "pipe", stderr: "pipe" });
  if (listed.exitCode !== 0) return [];
  const leftovers = listed.stdout
    .toString()
    .split("\n")
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      if (!match || Number(match[2]) !== session || match[3]!.startsWith("Z") || Number(match[1]) === process.pid) return [];
      return [{ pid: Number(match[1]), args: match[4]! }];
    });
  if (leftovers.length === 0) return [];
  const count = `${leftovers.length} process${leftovers.length === 1 ? "" : "es"}`;
  console.error(
    `::warning title=Test suite left processes running::${suite} left ${count} running after it exited; stopping ${leftovers
      .map(({ pid, args }) => `${pid} (${args.slice(0, 200)})`)
      .join(", ")}`,
  );
  for (const { pid } of leftovers) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
    }
  }
  return leftovers.map(({ pid }) => pid);
};

/**
 * What became of a suite whose time was up, in one line. Only a suite that the runner killed was stopped. One that ended by
 * itself keeps its own result, and one that was crashing counts as failed.
 */
export const stoppedNotice = (name: string, end: "stopped" | "crashing" | number): string => {
  if (end === "stopped") return `(stopped) ${name}: the test that was running has no result. It counts as stopped, not as failed.`;
  if (end === "crashing") return `${name} was crashing when the runner stopped it; it counts as failed.`;
  return `${name} ended by itself with exit code ${end} after its time was up; ${end === 0 ? "nothing was stopped" : "it counts as failed"}.`;
};

/**
 * Whether a process has crashed and the kernel is still writing its core dump, which takes seconds on GitHub. A SIGKILL in
 * that time replaces the signal of the crash, so afterwards the crash looks like a stop.
 */
const isCrashing = (pid: number): boolean => {
  try {
    return /^CoreDumping:\s*1$/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
  } catch {
    // The process is gone, or the system has no /proc.
    return false;
  }
};

/**
 * From now on, Linux hands a process whose parent has ended to this runner and not to the init process. So whatever a suite
 * starts stays below the runner, also in a session of its own and after the suite itself is gone.
 */
const adoptOrphans = (): void => {
  if (process.platform !== "linux") return;
  const setChildSubreaper = 36;
  const { int, u64 } = FFIType;
  try {
    const libc = dlopen("libc.so.6", { prctl: { args: [int, u64, u64, u64, u64], returns: int } });
    if (libc.symbols.prctl(setChildSubreaper, 1, 0, 0, 0) === 0) return;
  } catch {
    // Another C library; the message below says what is missing.
  }
  console.error("The runner cannot adopt processes here, so it may miss one that a test starts in a session of its own from now on.");
};

/**
 * How long a suite still runs after its time is up. A test that failed just before finishes its cleanup in this time and
 * prints its failure. Whatever is still running then is killed.
 */
const lastResultMs = 5_000;

/**
 * Stop a timed-out suite and its descendants before GitHub cancels the job without a runner error.
 *
 * Nothing is signalled before the end of `lastResultMs`. A signal reached the browsers and servers of a test first, and
 * Playwright closes its browsers on SIGTERM while the test goes on, so a test that was only too slow printed a failure
 * (#7412). SIGKILL reaches the test process before anything it uses, so no result that it prints comes from being stopped.
 */
export const runTestCommand = async (suite: TestSuite, env: Record<string, string | undefined>, timeoutMs?: number): Promise<number> => {
  if (timeoutMs !== undefined && timeoutMs <= 0) throw new Error("test run exceeded its time budget");
  const grouped = timeoutMs !== undefined && process.platform !== "win32";
  const child = Bun.spawn(suite.command, {
    cwd: suite.cwd,
    env,
    detached: grouped,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  if (timeoutMs === undefined) return child.exited;
  let expired = false;
  let killed = false;
  let crashing = false;
  let interrupted: "SIGINT" | "SIGTERM" | undefined;
  let force: ReturnType<typeof setTimeout> | undefined;
  // Playwright starts browsers in their own sessions. Remember descendants before
  // signalling the suite, since they can be reparented as soon as it exits.
  // lstart prevents a recycled PID from becoming a cleanup target.
  const descendants = new Map<number, string>();
  /** What else runs below the runner when it begins to stop the suite. Everything that comes later is of the suite. */
  let others: Set<number> | undefined;
  /** Records what belongs to the suite now, and returns every process of the machine. */
  const inspect = () => {
    const result = Bun.spawnSync(["ps", "-eo", "pid=,ppid=,pgid=,stat=,lstart="], { stdout: "pipe", stderr: "pipe" });
    if (result.exitCode !== 0) throw new Error(`Cannot inspect test descendants: ${result.stderr.toString()}`);
    const processes = result.stdout
      .toString()
      .trim()
      .split("\n")
      .flatMap((line) => {
        const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
        if (!match || Number(match[1]) === result.pid) return [];
        return [{ pid: Number(match[1]), parent: Number(match[2]), group: Number(match[3]), state: match[4]!, started: match[5]! }];
      });
    /** These processes and everything below them, parents before their children. */
    const below = (roots: typeof processes) => {
      const found = [...roots];
      for (const { pid } of found) found.push(...processes.filter((entry) => entry.parent === pid && !found.includes(entry)));
      return found;
    };
    const leader = processes.find((entry) => entry.pid === child.pid);
    const recycled = leader !== undefined && descendants.has(child.pid) && descendants.get(child.pid) !== leader.started;
    const ofSuite = recycled ? [] : below(processes.filter((entry) => entry.pid === child.pid || entry.group === child.pid));
    const ofRunner = below(processes.filter((entry) => entry.parent === process.pid));
    others ??= new Set(ofRunner.filter((entry) => !ofSuite.includes(entry)).map(({ pid }) => pid));
    for (const { pid, started } of [...ofSuite, ...ofRunner]) if (!others.has(pid)) descendants.set(pid, started);
    return processes;
  };
  const kill = (signal: NodeJS.Signals) => {
    if (!grouped) {
      child.kill(signal);
      return;
    }
    const processes = inspect();
    // Parents stand before their children. SIGKILL keeps that order: a test must not outlive its browser.
    const targets = signal === "SIGKILL" ? [...descendants] : [...descendants].reverse();
    for (const [pid, started] of targets) {
      if (!processes.some((entry) => entry.pid === pid && entry.started === started)) continue;
      if (signal === "SIGKILL" && isCrashing(pid)) crashing = true;
      try {
        process.kill(pid, signal);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
      }
    }
  };
  /**
   * Ends what is left of the suite. SIGKILL is delivered, not awaited, so a check right after it can still see a dying process
   * (#2208), and a process can start another one until it is gone. So this looks again until nothing is left (a zombie counts
   * as gone). Returns the PIDs still running after the wait.
   */
  const endDescendants = async (waitMs: number): Promise<number[]> => {
    const deadline = performance.now() + waitMs;
    for (;;) {
      kill("SIGKILL");
      await Bun.sleep(descendantPollMs);
      const running = inspect().flatMap(({ pid, state, started }) =>
        !state.startsWith("Z") && descendants.get(pid) === started ? [pid] : [],
      );
      if (running.length === 0 || performance.now() > deadline) return running;
    }
  };
  /** A parent that exits from now on must not hide what it started, before or after this moment. */
  const beginToStop = () => {
    inspect();
    adoptOrphans();
  };
  const stop = (signal: NodeJS.Signals) => {
    if (grouped) beginToStop();
    kill(signal);
    force ??= setTimeout(() => kill("SIGKILL"), 5_000);
  };
  const interrupt = (signal: "SIGINT" | "SIGTERM") => {
    interrupted = signal;
    stop(signal);
  };
  const onInterrupt = () => interrupt("SIGINT");
  const onTerminate = () => interrupt("SIGTERM");
  process.once("SIGINT", onInterrupt);
  process.once("SIGTERM", onTerminate);
  const timer = setTimeout(() => {
    expired = true;
    console.error(
      `::error title=Test shard over its time limit::Time budget exhausted during ${suite.name}; stopping the suite and its descendants`,
    );
    if (grouped) beginToStop();
    force ??= setTimeout(() => {
      killed = true;
      kill("SIGKILL");
    }, lastResultMs);
  }, timeoutMs);
  try {
    const code = await child.exited;
    // The signal that ended it, not the intent: the suite can end by itself while the runner is about to kill it.
    if (expired && !interrupted) {
      const stopped = crashing ? "crashing" : "stopped";
      console.error(stoppedNotice(suite.name, killed && child.signalCode === "SIGKILL" ? stopped : code));
    }
    if (expired || interrupted) {
      // The direct child can exit before its descendants.
      const survivors = grouped ? await endDescendants(descendantExitMs) : [];
      const reason = interrupted ? `test run interrupted by ${interrupted}` : "test run exceeded its time budget";
      throw new Error(survivors.length ? `${reason}; descendants still running after SIGKILL: ${survivors.join(", ")}` : reason);
    }
    if (grouped) stopLeftovers(suite.name, child.pid);
    return code;
  } finally {
    clearTimeout(timer);
    clearTimeout(force);
    process.off("SIGINT", onInterrupt);
    process.off("SIGTERM", onTerminate);
  }
};

const failedSuites = (names: readonly string[]): string => `Failed test suites (${names.length}): ${names.join(", ")}`;

const run = async (): Promise<void> => {
  if (Bun.argv.slice(2).includes("--help")) {
    console.log(`Usage: bun run test [options]

  --filter <substring>  Keep suites whose name or workspace path contains the substring.
                        Repeat to run the union of all matches, each suite once.
                        Each one has to match a suite of the selected kind.
  --exclude <substring> Remove matching suites after applying filters.
  --integration         Run only integration suites (requires CLOUD_TEST_*).
  --browser             Run only non-integration browser files.
  --shard <i/n>         Run shard i of n after filtering and excluding.
  --list                Print the selected suite names without running or connecting.
  --max-minutes <n>     Fail when the run exceeds n minutes.
  --help                Show this help without running tests.

Example: bun run test --filter apps/cloud/services/core --filter packages/cloud`);
    return;
  }
  const options = parseArgs(Bun.argv.slice(2));
  if (!options.list) runUnderHeavyLock();
  const started = performance.now();
  const workspaceRoot = join(import.meta.dir, "..");
  if (options.integration && !options.list && !hasIntegrationTarget()) {
    console.error("--integration needs at least one CLOUD_TEST_* variable (see scripts/fixtures/test-infra.ts).");
    process.exit(2);
  }

  let suites: TestSuite[];
  try {
    suites = await discoverTestSuites(workspaceRoot, options);
  } catch (error) {
    if (!(error instanceof UnmatchedFilterError)) throw error;
    console.error(error.message);
    process.exit(2);
  }
  if (options.list) {
    for (const suite of suites) console.log(suite.name);
    return;
  }
  const label = options.shard ? `shard ${options.shard.index}/${options.shard.total}` : "test run";
  if (options.shard) {
    const table = options.integration ? committedWeights.integration : options.browser ? committedWeights.browser : committedWeights.unit;
    const rank = unmeasuredRank(options.integration);
    const seconds = suites.reduce((sum, suite) => sum + suiteWeight(suite.name, table, rank), 0);
    console.log(`${label}: ${suites.length} suites, about ${(seconds / 60).toFixed(1)} min by scripts/test-weights.json`);
    const notice = unmeasuredNotice(
      suites.map((suite) => suite.name),
      table,
      rank,
    );
    if (notice) console.log(notice);
  }
  // Without any browser file the run would pass while WebKit tested nothing, for example after the launcher moved.
  // A shard or --exclude may leave nothing of the files that exist.
  if (
    options.browser &&
    suites.length === 0 &&
    (await discoverTestSuites(workspaceRoot, { integration: false, browser: true })).length === 0
  ) {
    console.error("--browser selected no test file that imports packages/ui/test/browser.");
    process.exit(2);
  }
  const preload = `--preload=${join(workspaceRoot, "scripts", "fixtures", "test-infra.ts")}`;
  const envFile = dotenvLeak(process.cwd(), process.execArgv);
  if (envFile) {
    console.error(
      `The test runner started without --no-env-file next to ${envFile}; start it with \`bun run test\` so tests never see development values.`,
    );
    process.exit(2);
  }
  const env: Record<string, string | undefined> = { ...Bun.env, BUN_OPTIONS: [Bun.env.BUN_OPTIONS, noEnvFile].filter(Boolean).join(" ") };
  applyTestRuntimeEnv(env);
  const failed: string[] = [];

  const remainingMs = () => (options.maxMinutes === undefined ? undefined : options.maxMinutes * 60_000 - (performance.now() - started));

  const natsTarget = readTestTarget(process.env, "nats");
  if (natsTarget) {
    console.log("\n=== integration NATS housekeeping ===");
    const code = await runTestCommand(
      {
        name: "integration NATS housekeeping",
        cwd: workspaceRoot,
        command: ["bun", join(workspaceRoot, "scripts", "fixtures", "test-sync.ts")],
      },
      env,
      remainingMs(),
    );
    if (code !== 0) throw new Error("integration NATS housekeeping failed");
  }

  try {
    if (options.integration && env.CLOUD_TEST_DATABASE_URL) {
      env.CLOUD_TEST_DATABASE_SCHEMA_HASH = integrationSchemaHash();
      await retainMigratedDatabaseTemplate(readTestTarget(env, "database")!, env.CLOUD_TEST_DATABASE_SCHEMA_HASH);
    }
    if (options.integration && process.env.CLOUD_TEST_DATABASE_URL) {
      console.log("\n=== integration database bootstrap ===");
      const bootstrap = await runTestCommand(
        {
          name: "integration database bootstrap",
          cwd: workspaceRoot,
          command: ["bun", join(workspaceRoot, "scripts", "fixtures", "integration-bootstrap.ts")],
        },
        env,
        remainingMs(),
      );
      if (bootstrap !== 0) {
        throw new Error("integration database bootstrap failed");
      }
    }

    if (options.browser && suites.length > 0) {
      console.log("\n=== browser warm-up ===");
      const warmup = await runTestCommand(
        { name: "browser warm-up", cwd: join(workspaceRoot, "packages", "ui"), command: ["bun", join("test", "browser-warmup.ts")] },
        env,
        Math.min(remainingMs() ?? browserWarmupMs, browserWarmupMs),
      );
      if (warmup !== 0) throw new Error("browser warm-up failed");
    }

    const table: Record<string, number> = options.integration
      ? committedWeights.integration
      : options.browser
        ? committedWeights.browser
        : committedWeights.unit;
    const paces: SuitePace[] = [];
    for (const suite of suites) {
      console.log(`\n=== ${suite.name} ===`);
      const started = performance.now();
      const weight = suiteWeight(suite.name, table, unmeasuredRank(options.integration));
      let code: number;
      try {
        code = await runTestCommand(
          suite,
          suite.command[1] === "run" ? { ...env, BUN_OPTIONS: [env.BUN_OPTIONS, preload].filter(Boolean).join(" ") } : env,
          remainingMs(),
        );
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("test run exceeded its time budget"))
          console.error(shardPaceNotice(label, paces, { name: suite.name, seconds: (performance.now() - started) / 1000, weight }));
        // The end of the run that names them is never reached.
        if (failed.length > 0) console.error(failedSuites(failed));
        throw error;
      }
      if (code !== 0) {
        failed.push(suite.name);
        // Read it at once: CI Postgres drops a statement of a lost client after client_connection_check_interval.
        if (options.integration && env.CLOUD_TEST_DATABASE_URL) console.log(await describeDatabaseActivity(env.CLOUD_TEST_DATABASE_URL));
      }
      const seconds = (performance.now() - started) / 1000;
      console.log(`=== ${suite.name}: ${seconds.toFixed(1)}s`);
      paces.push({ name: suite.name, seconds, weight });
      // Include the estimate for new suites, and report before a later suite can exhaust the shard (#5014).
      const notice =
        options.shard && code === 0 ? suiteTimeNotice(suite.name, seconds, weight, Object.hasOwn(table, suite.name)) : undefined;
      if (notice) console.log(notice);
      // The planning test can only inspect stored weights. Name observed overruns before a later suite spends
      // the shard budget; runner variability must not turn a passing suite into a failure (#5147, #5148).
      const sizeNotice =
        options.shard && !options.integration && !options.browser && code === 0 ? unitSuiteTimeNotice(suite.name, seconds) : undefined;
      if (sizeNotice) console.log(sizeNotice);
    }

    if (!options.integration && !options.browser && !hasIntegrationTarget()) {
      let skipped = 0;
      for (const suite of suites) skipped += (await listIntegrationFiles(suite.cwd)).length;
      console.log(`\n${skipped} integration test file(s) skipped: no CLOUD_TEST_* variable is set.`);
    }

    const minutes = (performance.now() - started) / 60_000;
    const limit = options.maxMinutes === undefined ? "" : ` (limit ${options.maxMinutes} min)`;
    console.log(`\n${label} took ${minutes.toFixed(1)} min${limit}`);
    const overLimit = options.maxMinutes !== undefined && minutes > options.maxMinutes;
    const notice = shardTimeNotice(label, minutes, options.maxMinutes, options.browser);
    if (notice) console.log(notice);
    if (overLimit) console.log(shardPaceNotice(label, paces));
    if (failed.length > 0) {
      console.error(`\n${failedSuites(failed)}`);
      process.exitCode = 1;
      return;
    }
    if (overLimit) {
      process.exitCode = 1;
      return;
    }

    console.log(`\nAll ${suites.length} test suites passed.`);
  } finally {
    await closeMigratedDatabaseTemplate();
  }
};

if (import.meta.main) await run();
