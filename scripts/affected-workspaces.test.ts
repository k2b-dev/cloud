import { expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  affectedWorkspaces,
  fullSelection,
  fullSetWorkspaces,
  fullShards,
  measuredShardCount,
  selectionFor,
  selectTests,
  shardsFor,
  testShardCounts,
  workspaceGraph,
} from "./affected-workspaces";
import { discoverTestSuites, parseArgs, planShards, selectSuites, shardTargetMinutes, type TestSuite } from "./run-tests";
import committedWeights from "./test-weights.json";
import { workspaceRoot } from "./workspace";

type Node = { name: string; dependsOn: string[]; references: string[] };
const graphOf = (nodes: Record<string, Partial<Node>>) =>
  new Map(
    Object.entries(nodes).map(([dir, node]) => [
      dir,
      {
        name: node.name ?? dir,
        dependsOn: node.dependsOn ?? [],
        references: node.references ?? [],
      },
    ]),
  );

// a <- b <- c through declared dependencies; d's tests read a file of c; e stands alone.
const graph = graphOf({
  "apps/cloud/services/a": {},
  "apps/cloud/services/b": { dependsOn: ["apps/cloud/services/a"] },
  "apps/cloud/services/c": { dependsOn: ["apps/cloud/services/b"] },
  "apps/cloud/services/d": { references: ["apps/cloud/services/c"] },
  "apps/cloud/services/e": {},
  "apps/cloud/services/f": { dependsOn: ["apps/cloud/services/d"] },
  "packages/ui": {},
});
// Scanning every workspace's source takes seconds; read the repository's graph once.
const real = workspaceGraph();
const [unit, webkit, integration] = await Promise.all([
  discoverTestSuites(workspaceRoot),
  discoverTestSuites(workspaceRoot, { integration: false, browser: true }),
  discoverTestSuites(workspaceRoot, { integration: true, exclude: "grids" }),
]);
const discovered = { unit, webkit, integration };
const fullCounts = await testShardCounts();
// Repository discovery reads thousands of files; prepare it outside a test's 5 s deadline.
const [docsSelection, weatherSelection, emptySelection] = await Promise.all([
  selectTests("pull_request", ["apps/cloud/docs/docs/en/x.md"]),
  selectTests("pull_request", ["apps/cloud/services/weather/src/x.ts"]),
  selectTests("pull_request", []),
]);
const selectedSuites = (kind: keyof typeof discovered, workspaces: string[]) =>
  selectSuites(discovered[kind], { integration: kind === "integration", workspaces }, workspaceRoot);

test("a change selects its workspace and every consumer through declared dependencies", () => {
  expect(affectedWorkspaces(["apps/cloud/services/a/src/index.ts"], graph)).toEqual([
    "apps/cloud/services/a",
    "apps/cloud/services/b",
    "apps/cloud/services/c",
    "apps/cloud/services/d",
  ]);
  expect(affectedWorkspaces(["apps/cloud/services/b/README.md", "apps/cloud/services/e/x.ts"], graph)).toEqual([
    "apps/cloud/services/b",
    "apps/cloud/services/c",
    "apps/cloud/services/d",
    "apps/cloud/services/e",
  ]);
  expect(affectedWorkspaces(["apps/cloud/services/e/x.ts"], graph)).toEqual(["apps/cloud/services/e"]);
});

test("a source reference selects the referencing workspace but not its consumers", () => {
  // d reads a file of c, so d's tests run; f depends on d's package, not on c.
  expect(affectedWorkspaces(["apps/cloud/services/c/src/x.ts"], graph)).toEqual(["apps/cloud/services/c", "apps/cloud/services/d"]);
});

test("shared workspaces, configuration, scripts, workflows and shared fixtures select the full set", () => {
  for (const file of [
    "packages/ui/src/x.ts",
    "scripts/run-tests.ts",
    "scripts/fixtures/test-infra.ts",
    "scripts/test-weights.json",
    "bun.lock",
    "package.json",
    "tsconfig.base.json",
    "packages/cloud/src/styles/global.css",
    ".github/workflows/ci.yml",
    "tests/a.test.ts",
    "patches/x.patch",
    "scripts/checks/code-no-source.ts",
    "scripts/checks/other-rule.baseline",
    ".github/README.md",
    "biome.json",
    "tests/fixtures/app-color.ts",
    "apps/cloud/services/a",
  ])
    expect({ file, selected: affectedWorkspaces(["apps/cloud/services/e/x.ts", file], graph) }).toEqual({ file, selected: "all" });
  // apps/cloud has a manifest, but its deployment files belong to every service.
  for (const file of [
    "apps/cloud/Dockerfile",
    "apps/cloud/compose.yml",
    "apps/cloud/deploy/compose.prod.yml",
    "apps/cloud/deploy/seccomp.json",
  ])
    expect({ file, selected: affectedWorkspaces([file], real) }).toEqual({ file, selected: "all" });
  // The project below tests/ is a workspace: a change to it is no change to the shared fixtures beside it.
  expect(affectedWorkspaces(["tests/fixtures/ui-ssr/src/page.tsx"], real)).toContain("tests/fixtures/ui-ssr");
  expect(affectedWorkspaces(["tests/fixtures/app-color.ts"], real)).toBe("all");
  expect(fullSetWorkspaces).toEqual([
    "packages/cloud",
    "apps/cloud/services/core",
    "packages/editor",
    "apps/cloud/services/gateway",
    "packages/ssr",
    "packages/stdlib",
    "packages/ui",
  ]);
});

test("documentation selects the packages whose tests read it; skill and root files select the full set", () => {
  const docs = affectedWorkspaces(["apps/cloud/docs/docs/en/platform/code-sdk.md"], real);
  expect(docs).toContain("packages/cloud");
  expect(docs).toContain("apps/cloud/services/assistant");
  expect(docs).toContain("apps/cloud/docs");
  const skills = affectedWorkspaces(["skills/cloud-cli/references/new.md"], real);
  expect(skills).toBe("all");
  for (const file of ["scripts/README.md", "README.md"]) expect(affectedWorkspaces([file], real)).toBe("all");
  expect(shardsFor("unit", selectedSuites("unit", []))).toEqual([1]);
});

test("the graph finds relative imports, quoted workspace paths and package names in each workspace's source", async () => {
  const root = mkdtempSync(join(tmpdir(), "cloud-affected-graph-"));
  try {
    const files: Record<string, string> = {
      "package.json": JSON.stringify({
        workspaces: {
          packages: [
            "apps/cloud/services/a",
            "apps/cloud/services/b",
            "apps/cloud/services/c",
            "apps/cloud/services/d",
            "apps/cloud/services/e",
          ],
        },
      }),
      "apps/cloud/services/a/package.json": JSON.stringify({ name: "@x/a" }),
      "apps/cloud/services/b/package.json": JSON.stringify({ name: "@x/b", dependencies: { "@x/a": "workspace:*" } }),
      "apps/cloud/services/c/package.json": JSON.stringify({ name: "@x/c" }),
      "apps/cloud/services/d/package.json": JSON.stringify({ name: "@x/d" }),
      "apps/cloud/services/e/package.json": JSON.stringify({ name: "@x/e" }),
      // A cron line and the MIME type for any file are no workspace globs; a glob over the packages directory is.
      "apps/cloud/services/a/src/schedule.ts": 'export const every = "*/5 * * * *"; export const accept = "*/*";',
      "apps/cloud/services/e/src/walk.test.ts":
        'for await (const path of new Bun.Glob("*/src/skills.ts").scan({ cwd: "../.." })) void path;',
      "apps/cloud/services/c/src/read.test.ts":
        'import { fixture } from "../../a/src/fixture";\nconst page = "apps/cloud/services/b/README.md";',
      "apps/cloud/services/d/src/names.test.ts":
        'import { b } from "@x/b/helpers";\nimport { rule } from "../../../scripts/checks/rule-a";',
      "scripts/checks/rule-a.ts": 'import { listFiles } from "./files";\nexport const rule = 1;',
      "scripts/checks/files.ts": "export const listFiles = 1;",
      "apps/cloud/services/a/node_modules/x/index.ts": 'import "../../../c/src/read.test";',
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    const scanned = workspaceGraph(root);
    expect(scanned.get("apps/cloud/services/b")?.dependsOn).toEqual(["apps/cloud/services/a"]);
    expect(scanned.get("apps/cloud/services/c")?.references.toSorted()).toEqual(["apps/cloud/services/a", "apps/cloud/services/b"]);
    expect(scanned.get("apps/cloud/services/d")?.references).toEqual(["apps/cloud/services/b"]);
    // node_modules are not the workspace's source.
    expect(scanned.get("apps/cloud/services/a")?.references).toEqual([]);
    expect(scanned.get("apps/cloud/services/e")?.references.toSorted()).toEqual([
      "apps/cloud/services/a",
      "apps/cloud/services/b",
      "apps/cloud/services/c",
      "apps/cloud/services/d",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * The 28 cross-workspace references without a declared dependency that the scan found on 29.11.2026 (#4672): a change
 * to the second workspace must run the first one's tests. When code drops a reference, drop its line here.
 */
const measuredReferences = [
  ["apps/cloud/services/assistant", "apps/cloud/services/mail"],
  ["apps/cloud/services/assistant", "apps/cloud/services/runner"],
  ["apps/cloud/services/chat", "apps/cloud/services/assistant"],
  ["packages/cloud", "apps/cloud/services/weather"],
  ["packages/cloud", "apps/cloud/services/grids"],
  ["packages/cloud", "apps/cloud/services/mail"],
  ["packages/cloud", "apps/cloud/services/gateway-ops"],
  ["packages/cloud", "apps/cloud/services/pulse"],
  ["packages/cloud", "apps/cloud/services/oauth"],
  ["packages/cloud", "apps/cloud/services/chat"],
  ["packages/cloud", "apps/cloud/services/assistant"],
  ["packages/cloud", "apps/cloud/docs"],
  ["apps/cloud/services/contacts", "apps/cloud/cli"],
  ["apps/cloud/services/core", "apps/cloud/cli"],
  ["apps/cloud/services/core", "apps/cloud/services/gateway-ops"],
  ["apps/cloud/services/core", "apps/cloud/services/mail"],
  ["apps/cloud/services/core", "apps/cloud/services/runner"],
  ["apps/cloud/services/core", "apps/cloud/services/assistant"],
  ["packages/editor", "apps/cloud/docs"],
  ["apps/cloud/services/filesv2", "apps/cloud/services/oauth"],
  ["apps/cloud/services/mail", "apps/cloud/cli"],
  ["apps/cloud/services/mail", "apps/cloud/services/spaces"],
  ["apps/cloud/services/notebooks", "apps/cloud/cli"],
  ["apps/cloud/services/runner", "apps/cloud/services/assistant"],
  ["apps/cloud/services/spaces", "apps/cloud/cli"],
  ["apps/cloud/services/spaces", "apps/cloud/services/mail"],
  ["packages/ui", "apps/cloud/docs"],
  ["apps/cloud/services/venue", "apps/cloud/cli"],
] as const;

test("each of the 28 measured references without a declared dependency selects its tests", () => {
  expect(measuredReferences).toHaveLength(28);
  for (const [from, to] of measuredReferences) {
    const selected = affectedWorkspaces([`${to}/src/changed.ts`], real);
    expect({ from, to, selected: selected === "all" || selected.includes(from) }).toEqual({ from, to, selected: true });
  }
});

const ci = readFileSync(join(workspaceRoot, ".github/workflows/ci.yml"), "utf8");
const changesStep = /^ {6}- id: filter\n[\s\S]*?(?=\n {2}\S|\n {2}#)/m.exec(ci)?.[0] ?? "";

test("a moved file counts at both paths: the changes job's diff lists the deletion and the addition (#4672 review 1)", () => {
  const diff = /changed=\$\((git diff [^)]*)\)/.exec(changesStep)?.[1];
  if (!diff) throw new Error("the changes job no longer sets changed=$(git diff …)");
  const repo = mkdtempSync(join(tmpdir(), "cloud-affected-rename-"));
  const command = (args: string[], input?: string) => {
    const run = Bun.spawnSync(args, {
      cwd: repo,
      env: { ...process.env, BASE: "HEAD^", TARGET: "HEAD" },
      stdin: input === undefined ? undefined : Buffer.from(input),
      stderr: "pipe",
    });
    if (run.exitCode !== 0)
      throw new Error(`${args.join(" ")} failed (exit ${run.exitCode}, signal ${run.signalCode}): ${run.stderr.toString()}`);
    return run.stdout.toString().trim();
  };
  try {
    command(["git", "init", "--bare", "--initial-branch=main", "--template=", "--quiet"]);
    // The contract is a tree diff, not porcelain commits or the working tree. Import both trees in one process,
    // with fixed identities and timestamps, without hooks, signing, an index or commit-time maintenance.
    const content = "export const shared = 'moved from Cloud to Mail';\n".repeat(20);
    command(
      ["git", "fast-import", "--quiet", "--done"],
      [
        "blob",
        "mark :1",
        `data ${Buffer.byteLength(content)}`,
        content,
        "commit refs/heads/main",
        "mark :2",
        "committer t <t@example.test> 946684800 +0000",
        "data 6",
        "before",
        "M 100644 :1 packages/cloud/src/x.ts",
        "",
        "commit refs/heads/main",
        "committer t <t@example.test> 946684801 +0000",
        "data 4",
        "move",
        "from :2",
        "R packages/cloud/src/x.ts apps/cloud/services/mail/src/x.ts",
        "",
        "done",
        "",
      ].join("\n"),
    );
    // The fixture really is a rename: dropping --no-renames from the CI command must lose the old path.
    expect(command(["git", "diff", "--name-only", "--find-renames", "HEAD^", "HEAD"])).toBe("apps/cloud/services/mail/src/x.ts");
    const changed = command(["bash", "-c", diff]).split("\n").filter(Boolean).toSorted();
    expect(changed).toEqual(["apps/cloud/services/mail/src/x.ts", "packages/cloud/src/x.ts"]);
    // Cloud is shared: whatever imported the old path runs too.
    expect(affectedWorkspaces(changed, real)).toBe("all");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("the PR diff uses its merge base and excludes changes that landed only on the base branch", () => {
  const repo = mkdtempSync(join(tmpdir(), "cloud-affected-base-"));
  const git = (...args: string[]) => {
    const run = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd: repo, stderr: "pipe" });
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
    return run.stdout.toString().trim();
  };
  try {
    git("init", "-q");
    writeFileSync(join(repo, "README.md"), "initial");
    git("add", ".");
    git("commit", "-qm", "initial");
    const ancestor = git("rev-parse", "HEAD");
    writeFileSync(join(repo, "app.ts"), "export const app = true;");
    git("add", ".");
    git("commit", "-qm", "app change");
    const target = git("rev-parse", "HEAD");
    git("checkout", "-qb", "base", ancestor);
    writeFileSync(join(repo, "styles.css"), "body {}");
    git("add", ".");
    git("commit", "-qm", "base changed");
    const mergeBase = /BASE=\$\((git merge-base [^)]*)\)/.exec(changesStep)?.[1];
    const diff = /changed=\$\((git diff [^)]*)\)/.exec(changesStep)?.[1];
    if (!mergeBase || !diff) throw new Error("PR selection must compute a merge base before diffing");
    const run = Bun.spawnSync(["bash", "-ec", `BASE=$(${mergeBase})\n${diff}`], {
      cwd: repo,
      env: { ...process.env, BASE: git("rev-parse", "HEAD"), TARGET: target },
    });
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString().trim()).toBe("app.ts");
    expect(changesStep).toContain('if [[ "$EVENT" == "pull_request" ]]; then\n            BASE=$(git merge-base');
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a queue entry with a merge commit is compared with the state right before it, not with an older one", () => {
  const root = mkdtempSync(join(tmpdir(), "cloud-affected-queue-"));
  const run = (cwd: string, args: string[], env: Record<string, string> = {}) => {
    const child = Bun.spawnSync(args, { cwd, env: { ...process.env, ...env }, stderr: "pipe" });
    if (child.exitCode !== 0) throw new Error(`${args.join(" ")} failed (exit ${child.exitCode}): ${child.stderr}`);
    return child.stdout.toString().trim();
  };
  const origin = join(root, "origin");
  const git = (...args: string[]) => run(origin, ["git", "-c", "user.name=t", "-c", "user.email=t@example.test", ...args]);
  const commit = (file: string) => {
    writeFileSync(join(origin, file), file);
    git("add", ".");
    git("commit", "-qm", file);
  };
  try {
    run(root, ["git", "init", "-q", "--initial-branch=main", "origin"]);
    // The step runs its fetch through this script, which every checkout holds.
    cpSync(join(workspaceRoot, ".github/retry.sh"), join(origin, ".github/retry.sh"), { recursive: true });
    commit("start");
    git("branch", "line/next");
    git("branch", "feature");
    commit("main-1");
    commit("main-2");
    // The first entry brings main into the line, the second is a change of several commits that began before it.
    git("checkout", "-qb", "queue-1", "line/next");
    git("merge", "-q", "--no-ff", "-m", "first entry", "main");
    git("checkout", "-q", "feature");
    for (const file of ["feature-1", "feature-2", "feature-3"]) commit(file);
    git("checkout", "-qb", "queue-2", "queue-1");
    git("merge", "-q", "--no-ff", "-m", "second entry", "feature");

    // The step's own commands, from choosing the base to the list of changed files.
    const compare = /if \[\[ "\$EVENT" == "pull_request" \]\]; then[\s\S]*?changed=\$\(git diff .*/.exec(changesStep)?.[0];
    if (!compare) throw new Error("the changes job no longer chooses a base and sets changed=$(git diff …)");
    const changed = (branch: string, base: string, event: string, target: string, depth: string[]) => {
      const clone = `${branch}-${event}`;
      run(root, ["git", "clone", "-q", ...depth, "--branch", branch, `file://${origin}`, clone]);
      const script = `set -euo pipefail\nall() { echo "compared with nothing"; }\n${compare}\nprintf '%s\\n' "$changed"`;
      return run(join(root, clone), ["bash", "-c", script], { BASE: base, EVENT: event, TARGET: target }).split("\n");
    };
    // The checkout of the queue has two commits of each side. GitHub names the entry ahead as the base.
    const queued = (branch: string, base: string) => changed(branch, git("rev-parse", base), "merge_group", "HEAD", ["--depth", "2"]);
    expect(queued("queue-1", "line/next")).toEqual(["main-1", "main-2"]);
    expect(queued("queue-2", "queue-1")).toEqual(["feature-1", "feature-2", "feature-3"]);
    // The base that GitHub names is also the first parent, which check-changeset.ts gets as HEAD^1.
    expect(git("rev-parse", "queue-2^1")).toBe(git("rev-parse", "queue-1"));
    // The pull request itself is compared with where it began, whatever the line got since.
    const feature = git("rev-parse", "feature");
    expect(changed("queue-2", git("rev-parse", "queue-1"), "pull_request", feature, [])).toEqual(["feature-1", "feature-2", "feature-3"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a workspace whose source loops over every workspace references all of them (#4672 review 2)", () => {
  expect(affectedWorkspaces(["apps/cloud/services/notebooks/src/index.ts"], real)).toContain("apps/cloud/services/core");
  // A glob over the packages directory (`*/src/skills.ts`) walks every app too (#4672 delta review): Assistant's menu copy
  // test reads every app's skills, and Mail's rule-retirement test every package's source.
  expect(affectedWorkspaces(["apps/cloud/services/notebooks/src/skills/cloud-notebooks/SKILL.md"], real)).toContain(
    "apps/cloud/services/assistant",
  );
  expect(affectedWorkspaces(["apps/cloud/services/venue/src/x.ts"], real)).toContain("apps/cloud/services/mail");
  for (const dir of [
    "apps/cloud/services/assistant",
    "packages/cloud",
    "apps/cloud/services/core",
    "apps/cloud/services/gateway",
    "apps/cloud/services/mail",
    "apps/cloud/services/runner",
  ]) {
    const others = [...real.keys()].filter((other) => other !== dir);
    expect({ dir, missing: others.filter((other) => !real.get(dir)!.references.includes(other)) }).toEqual({ dir, missing: [] });
  }
});

test("only a pull request selects partially; every other event runs the full set (#4672 review 3)", () => {
  const changed = ["apps/cloud/services/mail/src/x.ts"];
  expect(selectionFor("pull_request", changed, real)).toContain("apps/cloud/services/mail");
  for (const event of ["merge_group", "workflow_dispatch", "push", "schedule", "pull_request_target", ""])
    expect({ event, selection: selectionFor(event, changed, real) }).toEqual({ event, selection: "all" });
  // The changes job passes the event and has no other way to a partial selection.
  expect(changesStep).toContain("EVENT: ${{ github.event_name }}");
  expect(changesStep).toContain('bun scripts/affected-workspaces.ts --event "$EVENT"');
  expect(changesStep.match(/bun scripts\/affected-workspaces\.ts(?! --all)/g)?.length).toBe(1);
});

test("a quote closes only on the same quote character (#4672 review 4)", async () => {
  const root = mkdtempSync(join(tmpdir(), "cloud-affected-quotes-"));
  try {
    const files: Record<string, string> = {
      "package.json": JSON.stringify({ workspaces: { packages: ["apps/cloud/services/a", "apps/cloud/services/b"] } }),
      "apps/cloud/services/a/package.json": JSON.stringify({ name: "@x/a" }),
      "apps/cloud/services/b/package.json": JSON.stringify({ name: "@x/b" }),
      "apps/cloud/services/a/src/reads.test.ts": 'const label = "app\'s"; import { x } from "../../b/src/x";',
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    expect(workspaceGraph(root).get("apps/cloud/services/a")?.references).toEqual(["apps/cloud/services/b"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("WebKit follows actual selected browser tests, including documentation readers; only empty selections skip", () => {
  const docs = docsSelection;
  expect(docs.workspaces.split(" ")).toContain("apps/cloud/docs");
  expect(docs.browsertests).toBeTrue();
  expect(docs.integrationtests).toBeTrue();
  expect(emptySelection.workspaces).toBe("");
  expect(emptySelection.browsertests).toBeFalse();
  expect(emptySelection.integrationtests).toBeFalse();
  expect(emptySelection.webkitshards).toEqual([1]);
  expect(emptySelection.integrationshards).toEqual([1]);
  const app = weatherSelection;
  expect(app.workspaces.split(" ")).toContain("apps/cloud/services/weather");
  expect(app.browsertests).toBeTrue();
  expect(app.webkitshards.length).toBeLessThan(fullShards.webkit);
  expect(changesStep).toContain("grep -qx 'browsertests=true'");
});

test("the full set keeps today's shard counts; discovered suites plan the fewest shards that fit the target", () => {
  const weights = {
    unit: { "@x/a": 600, "@x/a behavior": 500, "@x/b": 900, "@x/e": 60, "workspace root scripts": 100 },
    browser: {},
    integration: {},
  };
  const suites = (names: string[]) => names.map((name) => ({ name, cwd: "", command: [] }));
  expect(fullSelection().unitshards).toHaveLength(fullShards.unit);
  // The root suites run in every selection.
  expect(shardsFor("unit", suites(["@x/e", "workspace root scripts"]), weights)).toEqual([1]);
  // 900, 600 + 500 and 100 s: two shards would put 1,100 s on one, above the 15-min target; three fit.
  expect(shardsFor("unit", suites(["@x/a", "@x/a behavior", "@x/b", "workspace root scripts"]), weights)).toEqual([1, 2, 3]);
  expect(shardsFor("unit", suites(["@x/b", "workspace root scripts"]), weights)).toEqual([1, 2]);
  // A brand new browser file has no weight yet, but must contribute the table median.
  expect(shardsFor("webkit", suites(["new-one", "new-two"]), { ...weights, browser: { old: 600 } })).toEqual([1, 2]);
  expect(shardsFor("webkit", [], weights)).toEqual([1]);
});

// #5464: a new integration suite without a weight counts at the runner's estimate (the 90th percentile), not the
// median, so a selection's plan never puts more on a shard than the runner does.
test("a selection with an unweighted integration suite plans it at the runner's estimate and gets enough shards", () => {
  // median 10 s, 90th percentile 500 s
  const integration = Object.fromEntries([
    ["@x/a one", 500],
    ["@x/z big", 500],
    ...Array.from({ length: 8 }, (_, index) => [`@x/z s${index}`, 10]),
  ]);
  const weights = { unit: {}, browser: {}, integration };
  const suites = (names: string[]) => names.map((name) => ({ name, cwd: "", command: [] }));
  // the measured suite alone: 500 s, one shard
  expect(shardsFor("integration", suites(["@x/a one"]), weights)).toEqual([1]);
  // with the new suite at 500 s the selection needs 1,000 s, above the 15-min target: two shards
  expect(shardsFor("integration", suites(["@x/a one", "@x/a new"]), weights)).toEqual([1, 2]);
});

test("new browser files and heavier unit suites grow the measured matrix without raising the target", () => {
  const suites = (count: number): TestSuite[] =>
    Array.from({ length: count }, (_, index) => ({ name: `suite ${index}`, cwd: "", command: [] }));
  const weights = { unit: { measured: 382 }, browser: { measured: 280 }, integration: {} };
  const browser = suites(60);
  expect(measuredShardCount("webkit", browser, weights, 30)).toBe(30);
  browser.push(...suites(1).map((suite) => ({ ...suite, name: "new browser file" })));
  const grown = measuredShardCount("webkit", browser, weights, 30);
  expect(grown).toBe(31);
  expect(Math.max(...planShards(browser, grown, weights.browser).map((shard) => shard.seconds))).toBeLessThanOrEqual(660);
  const unit = suites(30);
  expect(measuredShardCount("unit", unit, weights, 15)).toBe(15);
  expect(measuredShardCount("unit", unit, { ...weights, unit: { measured: 383 } }, 15)).toBe(16);
  expect(measuredShardCount("webkit", suites(1), weights, 30)).toBe(30);
  expect(() => measuredShardCount("webkit", suites(1), { ...weights, browser: { measured: 661 } })).toThrow("one suite exceeds");
});

test("more measured time adds an integration shard to the full set, and every suite still runs in exactly one", async () => {
  const root = mkdtempSync(join(tmpdir(), "cloud-affected-integration-"));
  try {
    // joined, or the runner would take this file for an integration test
    const gated = `import "${["..", "scripts", "fixtures", "test-infra"].join("/")}";`;
    const files = Array.from({ length: 21 }, (_, index) => `s${index}.integration.test.ts`);
    const sources: Record<string, string> = {
      "package.json": JSON.stringify({ workspaces: { packages: ["apps/cloud/services/*"] } }),
      "scripts/README.md": "",
      "tests/README.md": "",
      "apps/cloud/services/a/package.json": JSON.stringify({ name: "@x/a" }),
      "apps/cloud/services/grids/package.json": JSON.stringify({ name: "@x/grids" }),
      "apps/cloud/services/grids/g.integration.test.ts": gated,
      ...Object.fromEntries(files.map((file) => [`apps/cloud/services/a/${file}`, gated])),
    };
    for (const [path, content] of Object.entries(sources)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    const timed = (seconds: number) => ({
      unit: {},
      browser: {},
      // Grids has its own job: its time must not add a shard here.
      integration: { "@x/grids g.integration.test.ts": 800, ...Object.fromEntries(files.map((file) => [`@x/a ${file}`, seconds])) },
    });
    // 21 suites fill seven shards of 15 minutes with 15% in reserve up to 255 s each.
    for (const [seconds, count] of [
      [10, 7],
      [255, 7],
      [256, 8],
    ] as const) {
      const weights = timed(seconds);
      const counts = await testShardCounts("all", root, weights);
      expect({ seconds, count: counts.integration }).toEqual({ seconds, count });
      expect(fullSelection(counts).integrationshards).toEqual(Array.from({ length: count }, (_, index) => index + 1));
      // What each job of the matrix runs, with the arguments of ci.yml.
      const ran: string[] = [];
      for (const shard of fullSelection(counts).integrationshards) {
        const options = parseArgs(["--integration", "--exclude", "grids", "--shard", `${shard}/${count}`, "--workspaces", "all"]);
        const suites = await discoverTestSuites(root, { ...options, shard: undefined });
        ran.push(...selectSuites(suites, options, root, weights).map((suite) => suite.name));
      }
      expect(ran.toSorted()).toEqual(files.map((file) => `@x/a ${file}`).toSorted());
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the real graph plans shards that fit the target for every single workspace", () => {
  for (const dir of real.keys()) {
    const selected = affectedWorkspaces([`${dir}/x`], real);
    if (selected === "all") {
      expect(fullSetWorkspaces).toContain(dir);
      continue;
    }
    expect(selected).toContain(dir);
    for (const kind of ["unit", "webkit", "integration"] as const) {
      const shards = shardsFor(kind, selectedSuites(kind, selected));
      expect(shards.length).toBeGreaterThan(0);
      expect(shards.length).toBeLessThanOrEqual(fullCounts[kind]);
    }
  }
});

test("the runner keeps only the selected workspaces and the root suites; `all` keeps every suite, an empty list only the root", () => {
  const suite = (dir: string): TestSuite => ({ name: dir, cwd: join(workspaceRoot, dir), command: [] });
  const suites = ["apps/cloud/services/mail", "apps/cloud/services/mailbox", "apps/cloud/services/chat", "tests", "scripts"].map(suite);
  const names = (args: string[]) => selectSuites(suites, parseArgs(args), workspaceRoot).map((item) => item.name);
  expect(names(["--workspaces", "apps/cloud/services/mail"])).toEqual(["apps/cloud/services/mail", "tests", "scripts"]);
  expect(names(["--workspaces", "apps/cloud/services/mail apps/cloud/services/chat"])).toEqual([
    "apps/cloud/services/mail",
    "apps/cloud/services/chat",
    "tests",
    "scripts",
  ]);
  expect(names(["--workspaces", "all"])).toEqual(suites.map((item) => item.name));
  // A change only to rule files selects no workspace: the root suites still run.
  expect(names(["--workspaces", ""])).toEqual(["tests", "scripts"]);
  expect(() => parseArgs(["--workspaces"])).toThrow();
});

test("a planned selection fits its shards the same way the runner splits it", () => {
  const selected = affectedWorkspaces(["apps/cloud/services/mail/src/x.ts"], real);
  if (selected === "all") throw new Error("Mail is not a shared workspace");
  const { unit } = committedWeights;
  const owned = selectedSuites("unit", selected);
  const count = shardsFor("unit", owned).length;
  expect(Math.max(...planShards(owned, count, unit).map((shard) => shard.seconds))).toBeLessThanOrEqual(shardTargetMinutes() * 60);
});

test("a selection error fails open to full without needing a working graph", async () => {
  expect(
    await selectTests("pull_request", ["apps/cloud/services/weather/src/x.ts"], join(workspaceRoot, "missing-selection-root")),
  ).toEqual(fullSelection());
  for (const event of ["merge_group", "schedule", "workflow_dispatch"])
    expect(await selectTests(event, ["apps/cloud/services/weather/src/x.ts"], join(workspaceRoot, "missing-selection-root"))).toEqual(
      fullSelection(),
    );
  expect(changesStep).toContain("|| selection=$(bun scripts/affected-workspaces.ts --all)");
});
