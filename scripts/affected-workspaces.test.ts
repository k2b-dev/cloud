import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  "packages/a": {},
  "packages/b": { dependsOn: ["packages/a"] },
  "packages/c": { dependsOn: ["packages/b"] },
  "packages/d": { references: ["packages/c"] },
  "packages/e": {},
  "packages/f": { dependsOn: ["packages/d"] },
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
  selectTests("pull_request", ["docs-site/docs/en/x.md"]),
  selectTests("pull_request", ["packages/weather/src/x.ts"]),
  selectTests("pull_request", []),
]);
const selectedSuites = (kind: keyof typeof discovered, workspaces: string[]) =>
  selectSuites(discovered[kind], { integration: kind === "integration", workspaces }, workspaceRoot);

test("a change selects its workspace and every consumer through declared dependencies", () => {
  expect(affectedWorkspaces(["packages/a/src/index.ts"], graph)).toEqual(["packages/a", "packages/b", "packages/c", "packages/d"]);
  expect(affectedWorkspaces(["packages/b/README.md", "packages/e/x.ts"], graph)).toEqual([
    "packages/b",
    "packages/c",
    "packages/d",
    "packages/e",
  ]);
  expect(affectedWorkspaces(["packages/e/x.ts"], graph)).toEqual(["packages/e"]);
});

test("a source reference selects the referencing workspace but not its consumers", () => {
  // d reads a file of c, so d's tests run; f depends on d's package, not on c.
  expect(affectedWorkspaces(["packages/c/src/x.ts"], graph)).toEqual(["packages/c", "packages/d"]);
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
    "styles.css",
    ".github/workflows/ci.yml",
    "tests/a.test.ts",
    "patches/x.patch",
    "scripts/checks/code-no-source.ts",
    "scripts/checks/other-rule.baseline",
    ".github/README.md",
    "biome.json",
    "fixtures/ui-ssr/src/fixture.ts",
    "packages/a",
  ])
    expect({ file, selected: affectedWorkspaces(["packages/e/x.ts", file], graph) }).toEqual({ file, selected: "all" });
  expect(fullSetWorkspaces).toEqual([
    "packages/cloud",
    "packages/core",
    "packages/editor",
    "packages/gateway",
    "packages/ssr",
    "packages/stdlib",
    "packages/ui",
  ]);
});

test("documentation and skill files select the packages whose tests read them", () => {
  const docs = affectedWorkspaces(["docs-site/docs/en/platform/code-sdk.md"], real);
  expect(docs).toContain("packages/cloud");
  expect(docs).toContain("packages/assistant");
  expect(docs).toContain("docs-site");
  const skills = affectedWorkspaces(["skills/cloud-cli/references/new.md"], real);
  expect(skills === "all" || skills.includes("packages/cloud-cli")).toBeTrue();
  expect(skills === "all" || skills.includes("packages/assistant")).toBeTrue();
  expect(skills).toBe("all");
  for (const file of ["scripts/README.md", "README.md"]) expect(affectedWorkspaces([file], real)).toBe("all");
  expect(shardsFor("unit", selectedSuites("unit", []))).toEqual([1]);
});

test("the graph finds relative imports, quoted workspace paths and package names in each workspace's source", async () => {
  const root = mkdtempSync(join(tmpdir(), "cloud-affected-graph-"));
  try {
    const files: Record<string, string> = {
      "package.json": JSON.stringify({ workspaces: { packages: ["packages/a", "packages/b", "packages/c", "packages/d", "packages/e"] } }),
      "packages/a/package.json": JSON.stringify({ name: "@x/a" }),
      "packages/b/package.json": JSON.stringify({ name: "@x/b", dependencies: { "@x/a": "workspace:*" } }),
      "packages/c/package.json": JSON.stringify({ name: "@x/c" }),
      "packages/d/package.json": JSON.stringify({ name: "@x/d" }),
      "packages/e/package.json": JSON.stringify({ name: "@x/e" }),
      // A cron line and the MIME type for any file are no workspace globs; a glob over the packages directory is.
      "packages/a/src/schedule.ts": 'export const every = "*/5 * * * *"; export const accept = "*/*";',
      "packages/e/src/walk.test.ts": 'for await (const path of new Bun.Glob("*/src/skills.ts").scan({ cwd: "../.." })) void path;',
      "packages/c/src/read.test.ts": 'import { fixture } from "../../a/src/fixture";\nconst page = "packages/b/README.md";',
      "packages/d/src/names.test.ts": 'import { b } from "@x/b/helpers";\nimport { rule } from "../../../scripts/checks/rule-a";',
      "scripts/checks/rule-a.ts": 'import { listFiles } from "./files";\nexport const rule = 1;',
      "scripts/checks/files.ts": "export const listFiles = 1;",
      "packages/a/node_modules/x/index.ts": 'import "../../../c/src/read.test";',
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    const scanned = workspaceGraph(root);
    expect(scanned.get("packages/b")?.dependsOn).toEqual(["packages/a"]);
    expect(scanned.get("packages/c")?.references.toSorted()).toEqual(["packages/a", "packages/b"]);
    expect(scanned.get("packages/d")?.references).toEqual(["packages/b"]);
    // node_modules are not the workspace's source.
    expect(scanned.get("packages/a")?.references).toEqual([]);
    expect(scanned.get("packages/e")?.references.toSorted()).toEqual(["packages/a", "packages/b", "packages/c", "packages/d"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * The 28 cross-workspace references without a declared dependency that the scan found on 29.11.2026 (#4672): a change
 * to the second workspace must run the first one's tests. When code drops a reference, drop its line here.
 */
const measuredReferences = [
  ["packages/assistant", "packages/mail"],
  ["packages/assistant", "packages/runner"],
  ["packages/chat", "packages/assistant"],
  ["packages/cloud", "packages/weather"],
  ["packages/cloud", "packages/grids"],
  ["packages/cloud", "packages/mail"],
  ["packages/cloud", "packages/gateway-ops"],
  ["packages/cloud", "packages/pulse"],
  ["packages/cloud", "packages/oauth"],
  ["packages/cloud", "packages/chat"],
  ["packages/cloud", "packages/assistant"],
  ["packages/cloud", "docs-site"],
  ["packages/contacts", "packages/cloud-cli"],
  ["packages/core", "packages/cloud-cli"],
  ["packages/core", "packages/gateway-ops"],
  ["packages/core", "packages/mail"],
  ["packages/core", "packages/runner"],
  ["packages/core", "packages/assistant"],
  ["packages/editor", "docs-site"],
  ["packages/filesv2", "packages/oauth"],
  ["packages/mail", "packages/cloud-cli"],
  ["packages/mail", "packages/spaces"],
  ["packages/notebooks", "packages/cloud-cli"],
  ["packages/runner", "packages/assistant"],
  ["packages/spaces", "packages/cloud-cli"],
  ["packages/spaces", "packages/mail"],
  ["packages/ui", "docs-site"],
  ["packages/venue", "packages/cloud-cli"],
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
        "R packages/cloud/src/x.ts packages/mail/src/x.ts",
        "",
        "done",
        "",
      ].join("\n"),
    );
    // The fixture really is a rename: dropping --no-renames from the CI command must lose the old path.
    expect(command(["git", "diff", "--name-only", "--find-renames", "HEAD^", "HEAD"])).toBe("packages/mail/src/x.ts");
    const changed = command(["bash", "-c", diff]).split("\n").filter(Boolean).toSorted();
    expect(changed).toEqual(["packages/cloud/src/x.ts", "packages/mail/src/x.ts"]);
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

test("a workspace whose source loops over every workspace references all of them (#4672 review 2)", () => {
  expect(affectedWorkspaces(["packages/notebooks/src/index.ts"], real)).toContain("packages/core");
  // A glob over the packages directory (`*/src/skills.ts`) walks every app too (#4672 delta review): Assistant's menu copy
  // test reads every app's skills, and Mail's rule-retirement test every package's source.
  expect(affectedWorkspaces(["packages/notebooks/src/skills/cloud-notebooks/SKILL.md"], real)).toContain("packages/assistant");
  expect(affectedWorkspaces(["packages/venue/src/x.ts"], real)).toContain("packages/mail");
  for (const dir of ["packages/assistant", "packages/cloud", "packages/core", "packages/gateway", "packages/mail", "packages/runner"]) {
    const others = [...real.keys()].filter((other) => other !== dir);
    expect({ dir, missing: others.filter((other) => !real.get(dir)!.references.includes(other)) }).toEqual({ dir, missing: [] });
  }
});

test("only a pull request selects partially; every other event runs the full set (#4672 review 3)", () => {
  const changed = ["packages/mail/src/x.ts"];
  expect(selectionFor("pull_request", changed, real)).toContain("packages/mail");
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
      "package.json": JSON.stringify({ workspaces: { packages: ["packages/a", "packages/b"] } }),
      "packages/a/package.json": JSON.stringify({ name: "@x/a" }),
      "packages/b/package.json": JSON.stringify({ name: "@x/b" }),
      "packages/a/src/reads.test.ts": 'const label = "app\'s"; import { x } from "../../b/src/x";',
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    expect(workspaceGraph(root).get("packages/a")?.references).toEqual(["packages/b"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("WebKit follows actual selected browser tests, including documentation readers; only empty selections skip", () => {
  const docs = docsSelection;
  expect(docs.workspaces.split(" ")).toContain("docs-site");
  expect(docs.browsertests).toBeTrue();
  expect(docs.integrationtests).toBeTrue();
  expect(emptySelection.workspaces).toBe("");
  expect(emptySelection.browsertests).toBeFalse();
  expect(emptySelection.integrationtests).toBeFalse();
  expect(emptySelection.webkitshards).toEqual([1]);
  expect(emptySelection.integrationshards).toEqual([1]);
  const app = weatherSelection;
  expect(app.workspaces.split(" ")).toContain("packages/weather");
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
  const suites = ["packages/mail", "packages/mailbox", "packages/chat", "tests", "scripts"].map(suite);
  const names = (args: string[]) => selectSuites(suites, parseArgs(args), workspaceRoot).map((item) => item.name);
  expect(names(["--workspaces", "packages/mail"])).toEqual(["packages/mail", "tests", "scripts"]);
  expect(names(["--workspaces", "packages/mail packages/chat"])).toEqual(["packages/mail", "packages/chat", "tests", "scripts"]);
  expect(names(["--workspaces", "all"])).toEqual(suites.map((item) => item.name));
  // A change only to rule files selects no workspace: the root suites still run.
  expect(names(["--workspaces", ""])).toEqual(["tests", "scripts"]);
  expect(() => parseArgs(["--workspaces"])).toThrow();
});

test("a planned selection fits its shards the same way the runner splits it", () => {
  const selected = affectedWorkspaces(["packages/mail/src/x.ts"], real);
  if (selected === "all") throw new Error("Mail is not a shared workspace");
  const { unit } = committedWeights;
  const owned = selectedSuites("unit", selected);
  const count = shardsFor("unit", owned).length;
  expect(Math.max(...planShards(owned, count, unit).map((shard) => shard.seconds))).toBeLessThanOrEqual(shardTargetMinutes() * 60);
});

test("a selection error fails open to full without needing a working graph", async () => {
  expect(await selectTests("pull_request", ["packages/weather/src/x.ts"], join(workspaceRoot, "missing-selection-root"))).toEqual(
    fullSelection(),
  );
  for (const event of ["merge_group", "schedule", "workflow_dispatch"])
    expect(await selectTests(event, ["packages/weather/src/x.ts"], join(workspaceRoot, "missing-selection-root"))).toEqual(fullSelection());
  expect(changesStep).toContain("|| selection=$(bun scripts/affected-workspaces.ts --all)");
});
