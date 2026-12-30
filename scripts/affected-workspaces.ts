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
 * `tests/`, `patches/`, `.github/`, the lockfile, …) or inside a
 * shared workspace (`fullSetWorkspaces`). The workspace root suites under
 * `tests/` and `scripts/` run in every selection.
 *
 * A release entry (`.changeset/<name>.md`) is text for the next changelog, so it selects nothing.
 * Documentation can be a test input too: it selects its workspace and readers,
 * or the full set outside a workspace. Selection or discovery errors run the full set.
 */
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { discoverTestSuites, shardTargetMinutes, suiteWeight, type TestSuite, type TestWeights, unmeasuredRank } from "./run-tests";
import { recommendShardCount } from "./test-weights";
import committedWeights from "./test-weights.json";
import { workspacePackages, workspaceRoot } from "./workspace";

/** Shared workspaces: nearly every other workspace builds on them, so a change there runs everything. */
export const fullSetWorkspaces = [
  "packages/cloud",
  "apps/cloud/services/core",
  "packages/editor",
  "apps/cloud/services/gateway",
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
type PackageJson = { name?: string } & Partial<
  Record<"dependencies" | "devDependencies" | "peerDependencies" | "optionalDependencies", Record<string, string>>
>;

const dependencyFields = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

const sourceFiles = new Bun.Glob("**/*.{ts,tsx,js,jsx,mjs}");
const ignoredSource = /(^|\/)(node_modules|dist|build|_ssr)\//;
/** Quoted text that names a path: a relative path, or a workspace directory such as `apps/cloud/services/mail`. A quote closes on its own character. */
const quoted = /(["'`])((?:(?!\1)[^\n])+)\1/g;
/**
 * Source that walks every workspace: a workspace list helper, a quoted `packages/*` or `services/*` glob, or a quoted glob that
 * starts with an asterisk and a slash, which a test scans from the services directory, as Assistant's menu test does
 * for every app's `src/skills.ts`. The glob continues with a brace or a named folder, so a cron line (every five
 * minutes) or the MIME type for any file does not count.
 */
const everyWorkspace =
  /\b(?:packageIds|appIds|httpAppIds|workspacePackages)\(|["'`][^"'`\n]*(?:packages|services)\/\*|["'`]\*\/(?:\{|[A-Za-z_][\w.-]*\/)/;

/**
 * The other workspaces one workspace's source reaches without a declared dependency: a quoted
 * relative path that resolves into another workspace (an import or a file a test reads), a quoted
 * workspace directory, or an import of another workspace's package name. Source that walks every
 * workspace (a test over every app's declaration) references all of them.
 */
const sourceReferences = (root: string, dir: string, dirs: string[], dirByName: Map<string, string>) => {
  const byLength = dirs.toSorted((a, b) => b.length - a.length);
  const owner = (path: string) => byLength.find((candidate) => path === candidate || path.startsWith(`${candidate}/`));
  const found = new Set<string>();
  for (const file of sourceFiles.scanSync({ cwd: join(root, dir), onlyFiles: true })) {
    if (ignoredSource.test(file)) continue;
    const source = readFileSync(join(root, dir, file), "utf8");
    if (everyWorkspace.test(source)) for (const other of dirs) found.add(other);
    for (const [, , text] of source.matchAll(quoted)) {
      const resolved = text!.startsWith("../") ? relative(root, resolve(dirname(join(root, dir, file)), text!)) : undefined;
      const target = resolved
        ? owner(resolved)
        : (owner(text!.replace(/^\.?\//, "")) ?? dirByName.get(/^(@[^/]+\/)?[^/]+/.exec(text!)?.[0] ?? ""));
      if (target && target !== dir) found.add(target);
    }
  }
  found.delete(dir);
  return { references: [...found] };
};

/**
 * Workspace directory → package name, the workspace directories it declares as dependencies, those
 * its source reaches without one (`references`).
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

const releaseEntry = /^\.changeset\/[^/]+\.md$/;

/**
 * The workspaces a change to these files can break, or `all` when the full set must run: the changed
 * workspaces, their consumers through declared dependencies, transitively, and every workspace whose
 * source references one of those. A reference is mostly a test reading another package's file, so it
 * selects the referencing workspace's tests but not that workspace's consumers.
 */
export const affectedWorkspaces = (changed: string[], graph: Graph): string[] | "all" => {
  const dirs = [...graph.keys()].sort((a, b) => b.length - a.length);
  const touched = new Set<string>();
  for (const file of changed.map((line) => line.trim()).filter((path) => path && !releaseEntry.test(path))) {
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
  const referencing = [...graph].filter(([, { references }]) => references.some((target) => affected.has(target)));
  return [...new Set([...affected, ...referencing.map(([dir]) => dir)])].sort();
};

/** The selection for a CI event: only a pull request selects partially; the merge queue and every other event run the full set. */
export const selectionFor = (event: string, changed: string[], graph: Graph): string[] | "all" =>
  event === "pull_request" ? affectedWorkspaces(changed, graph) : "all";

/**
 * Plan the actual discovered suites, including new files without weights. Empty
 * modes use a placeholder matrix of one; their job condition skips it entirely.
 */
export const shardsFor = (kind: Kind, suites: TestSuite[], weights: TestWeights = committedWeights): number[] => {
  return Array.from({ length: measuredShardCount(kind, suites, weights) }, (_, index) => index + 1);
};

/** Fixed minimum counts remain available even when both graph and test discovery fail. */
export const fullSelection = (counts: Record<Kind, number> = fullShards) => ({
  workspaces: "all",
  unitshards: Array.from({ length: counts.unit }, (_, index) => index + 1),
  webkitshards: Array.from({ length: counts.webkit }, (_, index) => index + 1),
  integrationshards: Array.from({ length: counts.integration }, (_, index) => index + 1),
  browsertests: true,
  integrationtests: true,
});

/** Use precisely the runner's discovery and Grids exclusion; never start tests. */
export const selectTests = async (event: string, changed: string[], root = workspaceRoot) => {
  try {
    if (event !== "pull_request") return fullSelection(await testShardCounts("all", root));
    const graph = workspaceGraph(root);
    if (graph.size === 0) throw new Error("No workspace packages found");
    const workspaces = selectionFor(event, changed, graph);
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

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const event = args[0] === "--event" && args.length === 2 ? args[1] : undefined;
  if (args.includes("--help") || !(event !== undefined || (args.length === 1 && args[0] === "--all"))) {
    console.log(
      "usage: git diff --name-only --no-renames <base> HEAD | bun scripts/affected-workspaces.ts --event <github.event_name>\n       bun scripts/affected-workspaces.ts --all",
    );
    process.exit(args.includes("--help") ? 0 : 2);
  }
  const selection =
    event === undefined ? await selectTests("workflow_dispatch", []) : await selectTests(event, (await Bun.stdin.text()).split("\n"));
  for (const [key, value] of Object.entries(selection)) console.log(`${key}=${Array.isArray(value) ? JSON.stringify(value) : value}`);
}
