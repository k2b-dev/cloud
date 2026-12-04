/**
 * Which workspaces a change can break, and how many CI test shards they need.
 *
 *   git diff --name-only --no-renames <base> HEAD | bun scripts/affected-workspaces.ts --event pull_request
 *   bun scripts/affected-workspaces.ts --all                                 the full set
 *
 * It prints GitHub step outputs: `workspaces` (`all`, or the affected workspace
 * directories separated by spaces), `unitshards`, `webkitshards`, and
 * `integrationshards` (JSON arrays of shard numbers for the CI matrices), and
 * `browsertests` (whether the selection holds a workspace with browser tests).
 * Only a `pull_request` event selects partially; every other event runs the full set.
 *
 * A changed file inside a workspace affects that workspace and every workspace
 * that depends on it, transitively, through `dependencies`, `devDependencies`,
 * `peerDependencies`, or `optionalDependencies`. The full set runs when a
 * changed file lies outside every workspace (root configuration, `scripts/`,
 * `tests/`, `patches/`, `.github/`, the lockfile, `styles.css`, …) or inside a
 * shared workspace (`fullSetWorkspaces`). The workspace root suites under
 * `tests/` and `scripts/` run in every selection.
 *
 * `scripts/checks/` is no fallback path: the `check` job runs every rule over the
 * whole repository, and the rules' tests are in the always-run `scripts` root
 * suite. A changed rule file selects only the workspaces whose source imports it,
 * directly or through other files in `scripts/checks/`.
 */
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import {
  discoverTestSuites,
  planShards,
  shardTargetMinutes,
  suiteWeight,
  type TestSuite,
  type TestWeights,
  unmeasuredRank,
} from "./run-tests";
import { recommendShardCount } from "./test-weights";
import committedWeights from "./test-weights.json";
import { workspacePackages, workspaceRoot } from "./workspace";

/** Shared workspaces: nearly every other workspace builds on them, so a change there runs everything. */
export const fullSetWorkspaces = [
  "packages/cloud",
  "packages/core",
  "packages/editor",
  "packages/gateway",
  "packages/ssr",
  "packages/stdlib",
  "packages/ui",
];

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

/** Discover actual files so newly added, unmeasured browser tests contribute to capacity too. */
export const testShardCounts = async (workspaces: string[] | "all" = "all", root = workspaceRoot) => {
  const selected = workspaces === "all" ? undefined : workspaces;
  const [unit, webkit] = await Promise.all([
    discoverTestSuites(root, { integration: false, workspaces: selected }),
    discoverTestSuites(root, { integration: false, browser: true, workspaces: selected }),
  ]);
  return {
    unit: measuredShardCount("unit", unit, committedWeights, workspaces === "all" ? fullShards.unit : 1),
    webkit: measuredShardCount("webkit", webkit, committedWeights, workspaces === "all" ? fullShards.webkit : 1),
    integration: fullShards.integration,
  };
};
type PackageJson = { name?: string } & Partial<
  Record<"dependencies" | "devDependencies" | "peerDependencies" | "optionalDependencies", Record<string, string>>
>;

const dependencyFields = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

const sourceFiles = new Bun.Glob("**/*.{ts,tsx,js,jsx,mjs}");
const ignoredSource = /(^|\/)(node_modules|dist|build|_ssr)\//;
/** Quoted text that names a path: a relative path, or a workspace directory such as `packages/mail`. A quote closes on its own character. */
const quoted = /(["'`])((?:(?!\1)[^\n])+)\1/g;
/**
 * Source that walks every workspace: a workspace list helper, a quoted `packages/*` glob, or a quoted glob that
 * starts with an asterisk and a slash, which a test scans from the packages directory, as Assistant's menu test does
 * for every app's `src/skills.ts`. The glob continues with a brace or a named folder, so a cron line (every five
 * minutes) or the MIME type for any file does not count.
 */
const everyWorkspace =
  /\b(?:packageIds|appIds|httpAppIds|workspacePackages)\(|["'`][^"'`\n]*packages\/\*|["'`]\*\/(?:\{|[A-Za-z_][\w.-]*\/)/;
/** A file that starts a browser through packages/ui/test/browser, as the changes job's WebKit filter finds them. */
const browserImport = '/test/browser"';
/** Rule files: a change to one runs only the workspaces that import it (see the module comment). */
const checksDir = "scripts/checks/";
const withoutExtension = (path: string) => path.replace(/\.(?:tsx?|jsx?|mjs)$/, "");
const relativeImport = /(?:from|import)\s*\(?\s*["'](\.\.?\/[^"']+)["']/g;

/** A rule file and the files in `scripts/checks/` it imports, transitively, without extensions. */
const checkClosure = (root: string, start: string): Set<string> => {
  const seen = new Set<string>();
  const queue = [withoutExtension(start)];
  while (queue.length > 0) {
    const path = queue.pop()!;
    if (seen.has(path) || !path.startsWith(checksDir)) continue;
    seen.add(path);
    const file = [".ts", ".tsx", "/index.ts"].map((suffix) => join(root, path + suffix)).find((candidate) => Bun.file(candidate).size > 0);
    if (!file) continue;
    for (const [, spec] of readFileSync(file, "utf8").matchAll(relativeImport))
      queue.push(withoutExtension(relative(root, resolve(dirname(file), spec!))));
  }
  return seen;
};

/**
 * The other workspaces one workspace's source reaches without a declared dependency: a quoted
 * relative path that resolves into another workspace (an import or a file a test reads), a quoted
 * workspace directory, or an import of another workspace's package name. Source that walks every
 * workspace (a test over every app's declaration) references all of them. Also whether the
 * workspace has browser tests.
 */
const sourceReferences = (root: string, dir: string, dirs: string[], dirByName: Map<string, string>) => {
  const byLength = dirs.toSorted((a, b) => b.length - a.length);
  const owner = (path: string) => byLength.find((candidate) => path === candidate || path.startsWith(`${candidate}/`));
  const found = new Set<string>();
  const checks = new Set<string>();
  let browserTests = false;
  for (const file of sourceFiles.scanSync({ cwd: join(root, dir), onlyFiles: true })) {
    if (ignoredSource.test(file)) continue;
    const source = readFileSync(join(root, dir, file), "utf8");
    if (everyWorkspace.test(source)) for (const other of dirs) found.add(other);
    // The documentation's browser tests live in docs-site/src (ci.yml's WebKit filter).
    if (source.includes(browserImport) && !file.endsWith(".integration.test.ts") && (dir !== "docs-site" || file.startsWith("src/")))
      browserTests = true;
    for (const [, , text] of source.matchAll(quoted)) {
      const resolved = text!.startsWith("../") ? relative(root, resolve(dirname(join(root, dir, file)), text!)) : undefined;
      if (resolved?.startsWith(checksDir)) for (const path of checkClosure(root, resolved)) checks.add(path);
      const target = resolved
        ? owner(resolved)
        : (owner(text!.replace(/^\.?\//, "")) ?? dirByName.get(/^(@[^/]+\/)?[^/]+/.exec(text!)?.[0] ?? ""));
      if (target && target !== dir) found.add(target);
    }
  }
  found.delete(dir);
  return { references: [...found], checks: [...checks], browserTests };
};

/**
 * Workspace directory → package name, the workspace directories it declares as dependencies, those
 * its source reaches without one (`references`), and the rule files in `scripts/checks/` it imports
 * (`checks`, without extensions).
 */
export const workspaceGraph = (root = workspaceRoot) => {
  const dirs = workspacePackages(root);
  const manifests = new Map(dirs.map((dir) => [dir, JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")) as PackageJson]));
  const dirByName = new Map([...manifests].map(([dir, pkg]) => [pkg.name ?? dir, dir]));
  return new Map(
    [...manifests].map(([dir, pkg]) => [
      dir,
      {
        name: pkg.name ?? dir,
        dependsOn: [
          ...new Set(
            dependencyFields.flatMap((field) =>
              Object.keys(pkg[field] ?? {}).flatMap((name) => (dirByName.has(name) ? [dirByName.get(name)!] : [])),
            ),
          ),
        ].filter((dependency) => dependency !== dir),
        ...sourceReferences(root, dir, dirs, dirByName),
      },
    ]),
  );
};

type Graph = ReturnType<typeof workspaceGraph>;

/**
 * The workspaces a change to these files can break, or `all` when the full set must run: the changed
 * workspaces, their consumers through declared dependencies, transitively, and every workspace whose
 * source references one of those. A reference is mostly a test reading another package's file, so it
 * selects the referencing workspace's tests but not that workspace's consumers. A changed rule file
 * selects the workspaces that import it the same way.
 */
export const affectedWorkspaces = (changed: string[], graph: Graph): string[] | "all" => {
  const dirs = [...graph.keys()].sort((a, b) => b.length - a.length);
  const touched = new Set<string>();
  const changedChecks = new Set<string>();
  for (const file of changed.map((line) => line.trim()).filter(Boolean)) {
    if (file.startsWith(checksDir)) {
      changedChecks.add(withoutExtension(file));
      continue;
    }
    const dir = dirs.find((candidate) => file.startsWith(`${candidate}/`));
    if (!dir || fullSetWorkspaces.includes(dir)) return "all";
    touched.add(dir);
  }
  const consumers = new Map<string, string[]>();
  for (const [dir, { dependsOn }] of graph)
    for (const dependency of dependsOn) consumers.set(dependency, [...(consumers.get(dependency) ?? []), dir]);
  const affected = new Set(touched);
  const queue = [...touched];
  while (queue.length > 0) {
    for (const consumer of consumers.get(queue.pop()!) ?? []) {
      if (!affected.has(consumer)) {
        affected.add(consumer);
        queue.push(consumer);
      }
    }
  }
  const referencing = [...graph].filter(
    ([, { references, checks }]) => references.some((target) => affected.has(target)) || checks.some((path) => changedChecks.has(path)),
  );
  return [...new Set([...affected, ...referencing.map(([dir]) => dir)])].sort();
};

/** The selection for a CI event: only a pull request selects partially; the merge queue and every other event run the full set. */
export const selectionFor = (event: string, changed: string[], graph: Graph): string[] | "all" =>
  event === "pull_request" ? affectedWorkspaces(changed, graph) : "all";

/** Whether the selection holds a workspace with browser tests, so the WebKit job runs for it. */
export const hasBrowserTests = (workspaces: string[] | "all", graph: Graph): boolean =>
  workspaces === "all" || workspaces.some((dir) => graph.get(dir)?.browserTests === true);

const rootSuitePrefix = "workspace root ";

/** Whether a weight table entry belongs to one of these package names or to the workspace root suites. */
const ownsSuite = (names: string[], suite: string) =>
  suite.startsWith(rootSuitePrefix) || names.some((name) => suite === name || suite.startsWith(`${name} `));

/**
 * The shards one kind needs: the smallest count whose planned slowest shard fits the
 * target the full matrix is planned to, at most the full count, at least one. With
 * `discovered`, the suites the runner will actually run (a new one without a weight
 * counts at the runner's estimate); else the suites the weight table names.
 */
export const shardsFor = (
  kind: Kind,
  workspaces: string[] | "all",
  graph: Graph,
  weights: TestWeights = committedWeights,
  discovered?: readonly TestSuite[],
): number[] => {
  const total = (count: number) => Array.from({ length: count }, (_, index) => index + 1);
  if (workspaces === "all") return total(fullShards[kind]);
  const table = kind === "webkit" ? weights.browser : weights[kind];
  const names = workspaces.map((dir) => graph.get(dir)?.name ?? dir);
  // Grids runs its integration suites in its own job (`--exclude grids`).
  const suites: TestSuite[] = [...(discovered ?? Object.keys(table).map((name) => ({ name, cwd: "", command: [] })))].filter(
    (suite) => ownsSuite(names, suite.name) && !(kind === "integration" && suite.name.includes("grids")),
  );
  const target = shardTargetMinutes(kind === "webkit") * 60;
  const rank = unmeasuredRank(kind === "integration");
  for (let count = 1; count < fullShards[kind]; count += 1) {
    if (Math.max(...planShards(suites, count, table, rank).map((shard) => shard.seconds)) <= target) return total(count);
  }
  return total(fullShards[kind]);
};

/** The integration suites a selection runs, discovered as the runner discovers them (Grids runs in its own job). */
export const integrationSuites = (workspaces: string[] | "all", root = workspaceRoot): Promise<TestSuite[]> =>
  discoverTestSuites(root, { integration: true, exclude: "grids", workspaces: workspaces === "all" ? undefined : workspaces });

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const event = args[0] === "--event" && args.length === 2 ? args[1] : undefined;
  if (args.includes("--help") || !(event !== undefined || (args.length === 1 && args[0] === "--all"))) {
    console.log(
      "usage: git diff --name-only --no-renames <base> HEAD | bun scripts/affected-workspaces.ts --event <github.event_name>\n       bun scripts/affected-workspaces.ts --all",
    );
    process.exit(args.includes("--help") ? 0 : 2);
  }
  const graph = workspaceGraph();
  const workspaces = event === undefined ? "all" : selectionFor(event, (await Bun.stdin.text()).split("\n"), graph);
  const counts = await testShardCounts(workspaces);
  const integration = workspaces === "all" ? [] : await integrationSuites(workspaces);
  console.log(`workspaces=${workspaces === "all" ? "all" : workspaces.join(" ")}`);
  for (const kind of Object.keys(fullShards) as Kind[]) {
    const shards =
      kind === "integration"
        ? shardsFor(kind, workspaces, graph, committedWeights, integration)
        : Array.from({ length: counts[kind] }, (_, index) => index + 1);
    console.log(`${kind}shards=${JSON.stringify(shards)}`);
  }
  console.log(`browsertests=${hasBrowserTests(workspaces, graph)}`);
}
