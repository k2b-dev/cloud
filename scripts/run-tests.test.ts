import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { z } from "zod";
import { filesIntegrationCommand } from "../apps/cloud/services/filesv2/scripts/test-integration";
import { testShardCounts } from "./affected-workspaces";
import { compare, type Graph, parseJobLog } from "./compare-slow-job";
import { hasIntegrationTarget } from "./fixtures/test-infra-env";
import {
  behaviorIgnore,
  behaviorTest,
  discoverTestSuites,
  listIntegrationFiles,
  listOwnedIntegrationFiles,
  listTestFiles,
  type Options,
  parseArgs,
  planShards,
  runTestCommand,
  selectSuites,
  shardPaceNotice,
  shardTargetMinutes,
  shardTimeNotice,
  suiteTimeNotice,
  suiteWeight,
  type TestSuite,
  type TestWeights,
  unitSuiteCapSeconds,
  unitSuiteTimeNotice,
  unmeasuredNotice,
  unmeasuredRank,
} from "./run-tests";
import { parseCutSuites } from "./test-weights";
import { packageDir } from "./workspace";

const workspaceRoot = join(import.meta.dir, "..");
const preload = join(workspaceRoot, "scripts", "fixtures", "test-infra.ts");
// Repository-wide capacity discovery belongs outside an individual test's deadline.
const fullCounts = await testShardCounts();

test("Gateway Ops integration discovery covers every gated file, including widget timing", async () => {
  const cwd = join(workspaceRoot, "apps/cloud/services/gateway-ops");
  const files = await listIntegrationFiles(cwd);
  expect(files).toContain("src/widget-timing.integration.test.ts");
  const suites = await discoverTestSuites(workspaceRoot, { integration: true, filters: ["apps/cloud/services/gateway-ops"] });
  expect(suites.map((suite) => suite.name)).toEqual(files.map((file) => `@k2b/cloud-app-gateway-ops ${file}`));
  for (const [index, suite] of suites.entries()) {
    expect(suite.command).toEqual(["bun", "test", "--preload", preload, "--timeout", "30000", files[index]!]);
  }
});

test("Filesv2 integration shards cover each gated file once and leave ordinary src tests in their normal suite", async () => {
  const cwd = join(workspaceRoot, "apps/cloud/services/filesv2");
  const expected = await listIntegrationFiles(cwd);
  const listed = listOwnedIntegrationFiles(cwd);
  expect(listed).toEqual(expected);
  expect(new Set(listed).size).toBe(listed.length);
  expect(listed.every((file) => !file.includes(".browser.") && !behaviorTest.test(file))).toBe(true);
  expect(listed).toContain("test/filegate-stable-refs.integration.test.ts");
  const suites = await discoverTestSuites(workspaceRoot, { integration: true, filters: ["apps/cloud/services/filesv2"] });
  expect(suites.map((suite) => suite.name)).toEqual(listed.map((file) => `@k2b/cloud-app-filesv2 ${file}`));
  for (const [index, suite] of suites.entries()) {
    expect(suite.command).toEqual(["bun", "run", "test:integration", listed[index]!]);
  }
  const command = await filesIntegrationCommand();
  expect(command.slice(0, 10)).toEqual([
    process.execPath,
    "--no-env-file",
    "test",
    "--isolate",
    "--preload",
    preload,
    "--preload",
    join(cwd, "test/integration-preload.ts"),
    "--preload",
    join(cwd, "test/solid-ssr-preload.ts"),
  ]);
  expect(command.slice(10).map((file) => relative(cwd, file))).toEqual(expected);
  const file = listed[0]!;
  expect((await filesIntegrationCommand([file, file])).slice(10)).toEqual([resolve(cwd, file)]);
  await expect(filesIntegrationCommand(["src/frontend/Search.browser.test.ts"])).rejects.toThrow("not a Filesv2 integration file");
  await expect(filesIntegrationCommand(["../cloud/src/index.ts.test.ts"])).rejects.toThrow("not a Filesv2 integration file");
  await expect(filesIntegrationCommand(["src"])).rejects.toThrow("not a Filesv2 integration file");
  // The removed integration-job copies of ordinary tests remain in the package's unit command.
  const manifest = z.object({ scripts: z.object({ test: z.string() }) }).parse(await Bun.file(join(cwd, "package.json")).json());
  // every ordinary file of test/ (render tests, teardown diagnostics) runs there; behavior and integration files run elsewhere
  expect(manifest.scripts.test).toBe(
    "bun test --isolate ./src && bun test --isolate --path-ignore-patterns=**/*.behavior.test.* --path-ignore-patterns=**/*.integration.test.* ./test",
  );
  // The render tests of test/ hold JSX of their own, so the package preloads the compiler for every test it runs.
  const bunfig = z.object({ test: z.object({ preload: z.array(z.string()) }) });
  expect(bunfig.parse(Bun.TOML.parse(await Bun.file(join(cwd, "bunfig.toml")).text())).test.preload).toContain(
    "./test/solid-ssr-preload.ts",
  );
  const ordinary = (await listTestFiles(cwd)).filter((file) => file.startsWith("src/") && !listed.includes(file));
  expect(ordinary.length).toBeGreaterThan(0);
  expect(ordinary).toContain("src/frontend/Search.browser.test.ts");
  // CI runs the parts instead of `test`: together they pick each file of its two commands exactly once.
  const { scripts } = z.object({ scripts: z.record(z.string(), z.string()) }).parse(await Bun.file(join(cwd, "package.json")).json());
  const files = await listTestFiles(cwd);
  const picked = (script: string): string[] =>
    script.split(" && ").flatMap((part) => {
      const args = [...part.replaceAll("=", " ").matchAll(/'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2]!);
      const ignores = args.flatMap((arg, i) => (arg === "--path-ignore-patterns" ? [new Bun.Glob(args[i + 1]!)] : []));
      const folder = args.at(-1)!.slice(2);
      // Bun prunes a folder that matches an ignore pattern, with everything in it.
      const ignored = (file: string) =>
        file.split("/").some((_, i, names) => ignores.some((glob) => glob.match(names.slice(0, i + 1).join("/"))));
      return files.filter((file) => file.startsWith(`${folder}/`) && !ignored(file));
    });
  const parts = Object.keys(scripts).filter((script) => script.startsWith("test:part:"));
  expect(parts.flatMap((part) => picked(scripts[part]!)).toSorted()).toEqual(picked(scripts.test!).toSorted());
});

describe("root test orchestration", () => {
  test("preserves package-owned test commands and preloads the infrastructure gate elsewhere", async () => {
    const suites = await discoverTestSuites(workspaceRoot);
    const byName = new Map(suites.map((suite) => [suite.name, suite]));

    expect(byName.get("@k2b/ui")).toBeUndefined();
    expect(byName.get("@k2b/ui rest")?.command).toEqual(["bun", "run", "test:part:rest"]);
    expect(byName.get("@k2b/cloud-app-pulse")?.command).toEqual(["bun", "run", "test"]);
    expect(byName.get("@k2b/cloud-app-accounts")?.command).toEqual(["bun", "run", "test"]);
    // A package without a test script of its own; the gateway runs no SSR pages and keeps none.
    expect(byName.get("@k2b/cloud-app-gateway")?.command).toEqual(["bun", "test", "--preload", preload, behaviorIgnore]);
    expect(byName.get("workspace root scripts")?.command).toEqual(["bun", "test", "--preload", preload, behaviorIgnore]);
    // The project below tests/ runs once, with its own script, which builds @k2b/ui first.
    const ssrProject = "--path-ignore-patterns=fixtures/ui-ssr/**";
    expect(byName.get("workspace root tests")?.command).toEqual(["bun", "test", "--preload", preload, behaviorIgnore, ssrProject]);
    expect(byName.get("@k2b/ui-ssr-fixture")).toEqual({
      name: "@k2b/ui-ssr-fixture",
      cwd: join(workspaceRoot, "tests/fixtures/ui-ssr"),
      command: ["bun", "run", "test"],
    });
  });

  test("a folder leaves every kind of test of a workspace inside it to that workspace", async () => {
    const root = mkdtempSync(join(tmpdir(), "cloud-inner-workspace-"));
    try {
      // joined, or the runner would take this file for a browser and an integration test
      const imports = (...path: string[]) => `import "${["..", ...path].join("/")}";`;
      const files = {
        "package.json": JSON.stringify({ workspaces: { packages: ["tests/fixtures/inner"] } }),
        "tests/fixtures/inner/package.json": JSON.stringify({ name: "inner" }),
        "scripts/README.md": "",
        ...Object.fromEntries(
          ["tests/fixtures/inner", "tests"].flatMap((dir) => [
            [`${dir}/a.test.ts`, ""],
            [`${dir}/b.behavior.test.ts`, ""],
            [`${dir}/c.browser.test.ts`, imports("packages", "ui", "test", "browser")],
            [`${dir}/d.integration.test.ts`, imports("scripts", "fixtures", "test-infra")],
          ]),
        ),
      };
      for (const [path, source] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), source);
      }
      const names = async (options: Options) => (await discoverTestSuites(root, options)).map((suite) => suite.name);
      expect(await names({ integration: false })).toEqual([
        "inner",
        "inner behavior",
        "workspace root tests",
        "workspace root tests behavior",
      ]);
      expect(await names({ integration: false, browser: true })).toEqual([
        "inner c.browser.test.ts",
        "workspace root tests c.browser.test.ts",
      ]);
      expect(await names({ integration: true })).toEqual(["inner d.integration.test.ts", "workspace root tests d.integration.test.ts"]);
      const behavior = (await discoverTestSuites(root)).find((suite) => suite.name === "workspace root tests behavior");
      expect(behavior?.command.filter((part) => part.endsWith(".test.ts"))).toEqual([join(root, "tests/b.behavior.test.ts")]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("runs every workspace's behavior tests from the root in browser mode with the Solid DOM preload", async () => {
    const suites = await discoverTestSuites(workspaceRoot);
    const core = suites.find((suite) => suite.name === "@k2b/cloud-app-core behavior");
    expect(core?.cwd).toBe(join(workspaceRoot, "apps", "cloud", "services", "core"));
    expect(core?.command.slice(0, 10)).toEqual([
      "bun",
      "--no-env-file",
      `--cwd=${workspaceRoot}`,
      "test",
      "--preload",
      preload,
      "--isolate",
      "--conditions=browser",
      "--preload",
      join(workspaceRoot, "packages", "ui", "test", "solid-dom-preload.ts"),
    ]);
    expect(core?.command).toContain(join(workspaceRoot, "apps/cloud/services/core/test/consent.behavior.test.tsx"));
    expect(core?.command.some((arg) => arg.endsWith(".test.ts") && !arg.includes(".behavior."))).toBeFalse();
    expect(suites.some((suite) => suite.name === "@k2b/cloud-app-tools behavior")).toBeTrue();
  });

  test("covers every configured workspace that contains tests", async () => {
    const suites = await discoverTestSuites(workspaceRoot);
    const names = suites.map((suite) => suite.name);

    expect(names).toContain("@k2b/cloud-docs rest");
    expect(names).toContain("@k2b/cloud-app-gateway");
    expect(names).toContain("@k2b/cloud-app-tools");
    expect(names.slice(-2)).toEqual(["workspace root tests", "workspace root scripts"]);
    expect(names).toContain("@k2b/cloud-app-mail behavior");
  });

  test("integration mode runs one process per gated file or the package's own integration script", async () => {
    const suites = await discoverTestSuites(workspaceRoot, { integration: true });
    expect(suites.length).toBeGreaterThan(0);
    for (const suite of suites) {
      if (suite.command[1] === "run") {
        expect(suite.command.slice(0, 3)).toEqual(["bun", "run", "test:integration"]);
        // A package that lists its files runs each one as a suite named after it.
        if (suite.command.length === 4) expect(suite.name).toEndWith(` ${suite.command[3]}`);
        else expect(suite.command).toHaveLength(3);
        continue;
      }
      expect(suite.command.slice(0, 6)).toEqual(["bun", "test", "--preload", preload, "--timeout", "30000"]);
      expect(suite.command).toHaveLength(7);
      expect(await Bun.file(join(suite.cwd, suite.command[6]!)).text()).toContain("scripts/fixtures/test-infra");
    }
  });

  test("browser mode runs each file that starts a browser in a process of its own, without integration files", async () => {
    const suites = await discoverTestSuites(workspaceRoot, { integration: false, browser: true });
    const byName = new Map(suites.map((suite) => [suite.name, suite]));
    expect(byName.get("@k2b/ui src/styles/touch-targets.browser.test.ts")?.command).toEqual([
      "bun",
      "test",
      "--preload",
      preload,
      "--timeout",
      "30000",
      "src/styles/touch-targets.browser.test.ts",
    ]);
    // A behavior test that starts a browser keeps the browser conditions and the Solid DOM preload.
    expect(byName.get("@k2b/pwa-auth src/status-bar.behavior.test.ts")?.command).toContain("--conditions=browser");
    // Many steps through a real page outlast Bun's 5 s on a slow runner (#6614).
    for (const suite of suites) expect(suite.command.join(" ")).toContain(" --timeout 30000 ");
    expect(byName.has("@k2b/cloud-app-spaces src/frontend/[id]/_components/kanban/kanban-board.browser.test.ts")).toBeTrue();
    expect(suites.some((suite) => suite.name.includes("consent-browser.integration"))).toBeFalse();
    expect(suites.some((suite) => suite.name.includes("assistant src/artifacts/"))).toBeFalse();
    expect(byName.has("@k2b/cloud-app-assistant src/frontend/AssistantChatSidebar.browser.test.ts")).toBeTrue();
  });

  // Runs the runner itself. These selections start no suite, so they must not wait for a local heavy slot.
  const runRunner = (...args: string[]) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CLOUD_TEST_")));
    const run = Bun.spawnSync(["bun", "--no-env-file", join(workspaceRoot, "scripts", "run-tests.ts"), ...args], {
      cwd: workspaceRoot,
      env: { ...env, CLOUD_HEAVY_LOCK: "held" },
      stdout: "pipe",
      stderr: "pipe",
    });
    return { code: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString() };
  };

  test("a filter that matches nothing ends the run, also next to one that matches (#6672)", () => {
    const run = runRunner("--filter", "packages/ssr", "--filter", "apps/cloud/services/mial", "--filter", "no-such-suite");
    expect(run.code).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain('"apps/cloud/services/mial": no name or path contains it. Closest: apps/cloud/services/mail, ');
    expect(run.stderr).toContain('"no-such-suite": no name or path contains it.');
    expect(run.stderr).not.toContain('"packages/ssr"');
    expect(run.stderr.trim().split("\n").length).toBeLessThanOrEqual(4);
  });

  test("a name without a test of the wanted kind is called that, not wrong, also with --list", () => {
    for (const [flag, kind] of [
      ["--integration", "integration"],
      ["--browser", "browser"],
    ] as const) {
      const run = runRunner(flag, "--filter", "apps/cloud/cli", "--list");
      expect(run.code).toBe(2);
      expect(run.stderr).toContain(`"apps/cloud/cli": exists, but has no ${kind} test. It has unit tests.`);
      const wrong = runRunner(flag, "--filter", "no-such-suite", "--list");
      expect(wrong.code).toBe(2);
      expect(wrong.stderr).toContain(`--filter matched no ${kind} test.`);
      expect(wrong.stderr).toContain('"no-such-suite": no name or path contains it.');
    }
    // The default run selects whole packages, so a name that only an integration file carries has no unit test.
    const run = runRunner("--filter", "widget-timing.integration", "--list");
    expect(run.code).toBe(2);
    expect(run.stderr).toContain('"widget-timing.integration": exists, but has no unit test. It has integration tests.');
  });

  test("a selection that --exclude, a shard or --workspaces empties still succeeds", () => {
    for (const args of [
      ["--filter", "packages/ssr", "--exclude", "packages/ssr"],
      ["--filter", "packages/ssr", "--shard", "2/2"],
      ["--filter", "packages/ssr", "--workspaces", ""],
      ["--browser", "--filter", "touch-targets", "--shard", "2/2"],
      ["--browser", "--filter", "touch-targets", "--exclude", "touch-targets"],
    ]) {
      const run = runRunner(...args);
      expect(run.stderr).toBe("");
      expect(run.code).toBe(0);
      expect(run.stdout).toContain("All 0 test suites passed.");
      expect(run.stdout).not.toContain("browser warm-up");
    }
  });

  test("a failed browser warm-up stops the run before any suite starts", () => {
    const run = Bun.spawnSync(
      ["bun", "--no-env-file", join(workspaceRoot, "scripts", "run-tests.ts"), "--browser", "--filter", "touch-targets"],
      {
        cwd: workspaceRoot,
        // An unknown engine makes the warm-up's launcher throw before it starts a browser.
        env: { ...process.env, CLOUD_HEAVY_LOCK: "held", TEST_BROWSER: "no-such-engine" },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(run.exitCode).not.toBe(0);
    expect(run.stdout.toString()).toContain("=== browser warm-up ===");
    expect(run.stdout.toString()).not.toContain("touch-targets");
    expect(run.stderr.toString()).toContain("browser warm-up failed");
  });

  const makeSuites = (names: string[]): TestSuite[] =>
    names.map((name) => ({
      name,
      cwd: join(workspaceRoot, packageDir(name)),
      command: [],
    }));
  const names = (suites: TestSuite[]) => suites.map((suite) => suite.name);
  const weights: TestWeights = { integration: {}, browser: {}, unit: { a: 10, b: 1, c: 10, d: 1, e: 10, f: 1 } };

  test("help explains repeated filters without acquiring a heavy slot or running suites", () => {
    const run = Bun.spawnSync(["bun", "--no-env-file", join(workspaceRoot, "scripts", "run-tests.ts"), "--help"], {
      cwd: workspaceRoot,
      env: { ...process.env, CLOUD_HEAVY_LOCK: "", CI: "" },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 5000,
    });
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString()).toContain("Repeat to run the union of all matches, each suite once.");
    expect(run.stdout.toString()).toContain("--exclude");
    expect(run.stdout.toString()).not.toContain("test suites passed");
    expect(run.stderr.toString()).toBe("");
  });

  test("repeated filters preserve every parser value", () => {
    expect(parseArgs(["--filter", "apps/cloud/services/a", "--browser", "--filter", "apps/cloud/services/b"])).toEqual({
      integration: false,
      browser: true,
      filters: ["apps/cloud/services/a", "apps/cloud/services/b"],
    });
    expect(parseArgs([])).toEqual({ integration: false });
  });

  test("repeated filters select the union by name or path exactly once in discovery order", () => {
    const suites = makeSuites(["a", "b", "c"]);
    const options = parseArgs([
      "--filter",
      "apps/cloud/services/b",
      "--filter",
      "named-a",
      "--filter",
      "apps/cloud/services/b",
      "--filter",
      "missing",
    ]);
    // Match named-a by name only; b matches its relative workspace path.
    suites[0]!.name = "named-a";
    suites[0]!.cwd = join(workspaceRoot, "other");
    expect(names(selectSuites(suites, options, workspaceRoot))).toEqual(["named-a", "b"]);
    expect(names(selectSuites(suites, parseArgs([]), workspaceRoot))).toEqual(["named-a", "b", "c"]);
    expect(names(selectSuites(suites, parseArgs(["--filter", "missing"]), workspaceRoot))).toEqual([]);
    expect(names(selectSuites(suites, parseArgs(["--filter", ""]), workspaceRoot))).toEqual(["named-a", "b", "c"]);
  });

  test("repeated filters apply exclusions to the union before sharding", () => {
    const suites = makeSuites(["a", "b", "c", "d", "e", "f"]);
    const args = [
      "--filter",
      "apps/cloud/services/a",
      "--filter",
      "apps/cloud/services/b",
      "--filter",
      "apps/cloud/services/c",
      "--exclude",
      "apps/cloud/services/b",
    ];
    expect(names(selectSuites(suites, parseArgs(args), workspaceRoot, weights))).toEqual(["a", "c"]);
    expect(names(selectSuites(suites, parseArgs([...args, "--shard", "1/2"]), workspaceRoot, weights))).toEqual(["a"]);
    expect(names(selectSuites(suites, parseArgs([...args, "--shard", "2/2"]), workspaceRoot, weights))).toEqual(["c"]);
    expect(names(selectSuites(suites, parseArgs(["--exclude", "apps/cloud/services/b"]), workspaceRoot))).toEqual([
      "a",
      "c",
      "d",
      "e",
      "f",
    ]);
  });

  test("repeated filters reject a missing value at every occurrence", () => {
    for (const args of [
      ["--filter"],
      ["--filter", "apps/cloud/services/a", "--filter"],
      ["--filter", "--filter", "apps/cloud/services/b"],
      ["--filter", "apps/cloud/services/a", "--filter", "--browser"],
    ])
      expect(() => parseArgs(args)).toThrow("--filter expects a workspace substring");
  });

  test("filters and shards deterministically by measured suite time", () => {
    const suites = makeSuites(["a", "b", "c", "d", "e", "f"]);
    expect(names(selectSuites(suites, { integration: false, filters: ["apps/cloud/services/c"] }, workspaceRoot))).toEqual(["c"]);
    const select = (index: number) => selectSuites(suites, { integration: false, shard: { index, total: 2 } }, workspaceRoot, weights);
    // a -> 1, c -> 2, e -> 1, then all three 1-second suites -> 2.
    expect(names(select(1))).toEqual(["a", "e"]);
    expect(names(select(2))).toEqual(["b", "c", "d", "f"]);
    const loads = [select(1), select(2)].map((shard) => shard.reduce((sum, suite) => sum + suiteWeight(suite.name, weights.unit), 0));
    expect(loads).toEqual([20, 13]);
    expect(Math.abs(loads[0]! - loads[1]!)).toBeLessThanOrEqual(10);
    expect(planShards(suites, 2, weights.unit).map((shard) => shard.seconds)).toEqual(loads);
  });

  test("filters and excludes before planning shards", () => {
    const suites = makeSuites(["a", "b", "c", "d", "e", "f"]);
    const options = { integration: false, exclude: "apps/cloud/services/e", shard: { index: 1, total: 2 } };
    expect(names(selectSuites(suites, options, workspaceRoot, weights))).toEqual(["a", "b", "f"]);
    expect(names(selectSuites(suites, { ...options, filters: ["apps/cloud/services/c"] }, workspaceRoot, weights))).toEqual(["c"]);
  });

  test("covers every suite exactly once for every shard count, including empty shards", () => {
    const suites = makeSuites(["a", "b", "c", "d", "e", "f", "g", "h", "unknown"]);
    const table = { a: 10, b: 1, c: 10, d: 1, e: 0, f: 3, g: 3, h: 5 };
    for (const total of [1, 2, 3, 4, 5, 6, 12]) {
      const shards = planShards(suites, total, table);
      const all = shards.flatMap((shard) => names(shard.suites));
      expect(shards).toHaveLength(total);
      expect(all.toSorted()).toEqual(names(suites).toSorted());
      expect(new Set(all).size).toBe(suites.length);
    }
    expect(planShards([], 3, table)).toEqual(Array.from({ length: 3 }, () => ({ suites: [], seconds: 0 })));
  });

  test("keeps membership independent of input order, and runs each shard in discovery order", () => {
    const suites = makeSuites(["a", "b", "c", "d", "e", "f"]);
    const shuffled = makeSuites(["f", "c", "e", "b", "d", "a"]);
    const original = planShards(suites, 2, weights.unit);
    const reordered = planShards(shuffled, 2, weights.unit);
    expect(reordered.map((shard) => names(shard.suites))).toEqual([
      ["e", "a"],
      ["f", "c", "b", "d"],
    ]);
    expect(reordered.map((shard) => names(shard.suites).toSorted())).toEqual(original.map((shard) => names(shard.suites).toSorted()));
    expect(names(suites)).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(names(shuffled)).toEqual(["f", "c", "e", "b", "d", "a"]);
  });

  test("breaks weight ties by code-unit name order and load ties by count, then index", () => {
    const suites = makeSuites(["ä", "a", "Z", "A"]);
    expect(planShards(suites, 2, {}).map((shard) => names(shard.suites))).toEqual([
      ["a", "A"],
      ["ä", "Z"],
    ]);
    // All loads tie at zero; suite counts must still spread work over every shard.
    expect(planShards(makeSuites(["d", "b", "c", "a"]), 3, { a: 0, b: 0, c: 0, d: 0 }).map((shard) => names(shard.suites))).toEqual([
      ["d", "a"],
      ["b"],
      ["c"],
    ]);
  });

  // #5464: a slow new integration suite counted at the median squeezed a shard past its budget with no failing test.
  test("an unknown integration suite counts at its table's 90th percentile (nearest rank); unit and WebKit keep the median", () => {
    const ten = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`s${index}`, index + 1]));
    expect(unmeasuredRank(true)).toBe(0.9);
    expect(unmeasuredRank(false)).toBe(0.5);
    expect(suiteWeight("unknown", ten, unmeasuredRank(true))).toBe(9);
    expect(suiteWeight("unknown", ten, unmeasuredRank(false))).toBe(5.5);
    expect(suiteWeight("unknown", { a: 9, b: 1, c: 4 }, 0.9)).toBe(9);
    expect(suiteWeight("unknown", {}, 0.9)).toBe(1);
    expect(suiteWeight("s0", ten, 0.9)).toBe(1);
    // planned at that estimate, two new suites weigh as two slow ones, not as two average ones
    const suites = makeSuites(["s9", "new-a", "new-b"]);
    expect(planShards(suites, 2, ten, 0.9).map((shard) => shard.seconds)).toEqual([10, 18]);
    expect(planShards(suites, 2, ten).map((shard) => shard.seconds)).toEqual([10, 11]);
  });

  test("a shard names its unmeasured suites in one notice, and says nothing when all are measured", () => {
    const ten = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`s${index}`, index + 1]));
    expect(unmeasuredNotice(["s0", "s1"], ten, 0.9)).toBeUndefined();
    expect(unmeasuredNotice(["s0", "new-a", "new-b"], ten, 0.9)).toBe(
      "::notice title=Unmeasured test suites::2 suite(s) planned at the 9 s estimate until measured: new-a, new-b; refresh scripts/test-weights.json with `bun scripts/test-weights.ts --run <id>`",
    );
  });

  test("unknown and invalid weights use the mode's median, or one for an empty table", () => {
    expect(suiteWeight("unknown", { a: 9, b: 1, c: 4 })).toBe(4);
    expect(suiteWeight("unknown", { a: 9, b: 1, c: 4, d: 6 })).toBe(5);
    expect(suiteWeight("unknown", {})).toBe(1);
    const table = { a: 0, b: 4, negative: -1, infinite: Infinity, nan: NaN };
    for (const name of ["unknown", "negative", "infinite", "nan"]) expect(suiteWeight(name, table)).toBe(2);
    expect(suiteWeight("a", table)).toBe(0);
    expect(suiteWeight("unknown", { invalid: -1 })).toBe(1);
  });

  test("spreads new unmeasured files across the least-loaded shards deterministically", () => {
    const suites = makeSuites(["slow", "fast", ...Array.from({ length: 9 }, (_, index) => `new-${index}`)]);
    const table = { slow: 90, fast: 10 };
    const plan = planShards(suites, 3, table);
    expect(planShards([...suites].reverse(), 3, table).map((shard) => names(shard.suites).toSorted())).toEqual(
      plan.map((shard) => names(shard.suites).toSorted()),
    );
    expect(plan.flatMap((shard) => names(shard.suites)).toSorted()).toEqual(names(suites).toSorted());
    expect(new Set(plan.flatMap((shard) => names(shard.suites))).size).toBe(suites.length);
    expect(Math.max(...plan.map((shard) => shard.seconds)) - Math.min(...plan.map((shard) => shard.seconds))).toBeLessThanOrEqual(50);
    expect(plan.every((shard) => shard.suites.some((suite) => suite.name.startsWith("new-")))).toBeTrue();
  });

  test("selects weights for the requested mode", () => {
    const suites = makeSuites(["a", "b", "c", "d", "e", "f"]);
    const tables: TestWeights = {
      integration: { a: 1, b: 1, c: 1, d: 10, e: 10, f: 10 },
      unit: weights.unit,
      browser: { a: 1, b: 10, c: 1, d: 10, e: 1, f: 10 },
    };
    const select = (browser: boolean, integration = false) =>
      [1, 2].map((index) => names(selectSuites(suites, { integration, browser, shard: { index, total: 2 } }, workspaceRoot, tables)));
    expect(select(false)).toEqual([
      ["a", "e"],
      ["b", "c", "d", "f"],
    ]);
    expect(select(false, true)).toEqual([
      ["d", "f"],
      ["a", "b", "c", "e"],
    ]);
    expect(select(true)).toEqual([
      ["b", "f"],
      ["a", "c", "d", "e"],
    ]);
  });

  test("reports wall time and fails a run that exceeds its budget even with no failed suites", () => {
    for (const maxMinutes of ["0.000001", "60"]) {
      const run = Bun.spawnSync(
        [
          "bun",
          "--no-env-file",
          join(workspaceRoot, "scripts", "run-tests.ts"),
          "--filter",
          "packages/ssr",
          "--exclude",
          "packages/ssr",
          "--max-minutes",
          maxMinutes,
        ],
        {
          cwd: workspaceRoot,
          env: {
            ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CLOUD_TEST_"))),
            CLOUD_HEAVY_LOCK: "held",
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const stdout = run.stdout.toString();
      expect(stdout).toMatch(/test run took \d+\.\d min \(limit /);
      if (maxMinutes === "60") {
        expect(run.exitCode).toBe(0);
        expect(stdout).not.toContain("::error");
        expect(stdout).toContain("All 0 test suites passed.");
      } else {
        expect(run.exitCode).toBe(1);
        expect(stdout.split("::error title=Test shard over its time limit::")).toHaveLength(2);
        expect(stdout).toContain("::notice title=Test shard pace against its weights::test run: no suite finished.");
        expect(stdout.trim().endsWith("All 0 test suites passed.")).toBeFalse();
      }
    }
  });

  test("parses arguments and rejects malformed shards", () => {
    expect(parseArgs(["--integration", "--filter", "gateway", "--shard", "2/3", "--max-minutes", "20", "--list"])).toEqual({
      integration: true,
      filters: ["gateway"],
      maxMinutes: 20,
      list: true,
      shard: { index: 2, total: 3 },
    });
    expect(parseArgs(["--browser", "--shard", "1/2"])).toEqual({ integration: false, browser: true, shard: { index: 1, total: 2 } });
    expect(() => parseArgs(["--shard", "0/3"])).toThrow();
    expect(() => parseArgs(["--shard", "4/3"])).toThrow();
    expect(() => parseArgs(["--bogus"])).toThrow();
  });

  test("parses positive minute budgets and rejects malformed values", () => {
    expect(parseArgs(["--max-minutes", "20"])).toEqual({ integration: false, maxMinutes: 20 });
    expect(parseArgs(["--browser", "--shard", "2/5", "--max-minutes", "20"])).toEqual({
      integration: false,
      browser: true,
      shard: { index: 2, total: 5 },
      maxMinutes: 20,
    });
    expect(parseArgs(["--max-minutes", "0.0001"]).maxMinutes).toBe(0.0001);
    for (const value of ["0", "-1", "abc", "Infinity", "--browser", undefined]) {
      const args = value === undefined ? ["--max-minutes"] : ["--max-minutes", value];
      expect(() => parseArgs(args)).toThrow(`--max-minutes expects a positive number of minutes, got "${value}"`);
    }
  });

  test("detects configured integration targets", () => {
    expect(hasIntegrationTarget({})).toBeFalse();
    expect(hasIntegrationTarget({ CLOUD_TEST_DATABASE_URL: " " })).toBeFalse();
    expect(hasIntegrationTarget({ CLOUD_TEST_NATS_SERVERS: "nats://localhost:4222" })).toBeTrue();
  });
});

test("discovers ClickHouse and versioned Pulse migration files as isolated integration suites", async () => {
  const suites = await discoverTestSuites(workspaceRoot, { integration: true });
  for (const name of [
    "src/store/check.integration.test.ts",
    "src/api/admin-store.integration.test.ts",
    "src/migrate.integration.test.ts",
    "integration/test-clickhouse-cleanup.integration.test.ts",
  ]) {
    const suite = suites.find((item) => item.name.endsWith(name));
    expect(suite).toBeDefined();
    expect(suite?.command.at(-1)).toBe(name);
  }
  expect(suites.some((suite) => suite.name.endsWith("src/schema.integration.test.ts") && suite.name.includes("cloud-app-pulse"))).toBe(
    false,
  );
});

test("keeps the shared workflow engine in Cloud's isolated CI integration suites", async () => {
  const suites = await discoverTestSuites(workspaceRoot, {
    integration: true,
    filters: ["src/workflows/store/events.integration.test.ts"],
  });
  expect(suites).toEqual([
    {
      name: "@k2b/cloud src/workflows/store/events.integration.test.ts",
      cwd: join(workspaceRoot, "packages/cloud"),
      command: ["bun", "test", "--preload", preload, "--timeout", "30000", "src/workflows/store/events.integration.test.ts"],
    },
  ]);
});

for (const mode of ["unit", "webkit", "integration"] as const) {
  test(`CI ${mode} shards cover the selection exactly once and fit the measured budget`, async () => {
    const matrixJob = z.object({
      "timeout-minutes": z.number(),
      strategy: z.object({ "fail-fast": z.boolean(), matrix: z.object({ shard: z.string() }) }),
      steps: z.array(z.object({ run: z.string().optional() })),
    });
    const read = async (name: string) => Bun.YAML.parse(await Bun.file(join(workspaceRoot, ".github/workflows", name)).text());
    const workflow = z.object({ jobs: z.looseObject({ gate: z.object({ needs: z.array(z.string()) }) }) }).parse(await read("ci.yml"));
    // ci.yml and nightly.yml share the WebKit shards, see nightly-webkit.test.ts.
    const shared = mode === "webkit";
    const job = matrixJob.parse(shared ? (await read("webkit.yml")).jobs.webkit : workflow.jobs[mode]);
    // Use the same measured counts as the changes job; new files grow the matrix instead of failing a fixed count.
    expect(job.strategy.matrix.shard).toBe(`\${{ fromJSON(${shared ? "inputs.shards" : `needs.changes.outputs.${mode}shards`}) }}`);
    const shards = Array.from({ length: fullCounts[mode] }, (_, index) => index + 1);
    const command = job.steps.find((step) => step.run?.startsWith("bun run test "))?.run;
    if (!command) throw new Error(`${mode} job needs its test runner command`);
    const selection = `--workspaces "\${{ ${shared ? "inputs" : "needs.changes.outputs"}.workspaces }}"`;
    expect(command).toContain(selection);
    const options = parseArgs(
      command
        .replace("${{ matrix.shard }}", "1")
        .replace("${{ strategy.job-total }}", String(shards.length))
        .replace(selection, "--workspaces all")
        .split(" ")
        .slice(3),
    );
    expect(options.workspaces).toBeUndefined();
    expect(options.integration).toBe(mode === "integration");
    expect(Boolean(options.browser)).toBe(mode === "webkit");
    if (options.integration) expect(options.exclude).toBe("grids");
    expect(options.shard?.total).toBe(shards.length);
    expect(shards).toEqual(Array.from({ length: shards.length }, (_, index) => index + 1));
    expect(job.strategy["fail-fast"]).toBeFalse();
    expect(options.maxMinutes).toBe(20);
    // The budget has to end a slow shard before GitHub does, or the log is lost: beside the budget the job
    // limit holds the setup and the end of the job, which took up to about 5 minutes during an Actions incident.
    expect(job["timeout-minutes"]).toBeGreaterThan(options.maxMinutes! + 5);
    // A lost machine holds up the merge queue until the limit, so the limit must not drift far above the budget.
    expect(job["timeout-minutes"]).toBeLessThan(options.maxMinutes! + 10);
    // Check the whole plan once. Rediscovering and planning the entire repository per WebKit shard timed out under load.
    const all = await discoverTestSuites(workspaceRoot, { ...options, shard: undefined });
    const weights = (await import("./test-weights.json")).default[mode === "webkit" ? "browser" : mode];
    const rank = unmeasuredRank(mode === "integration");
    const selected = planShards(all, shards.length, weights, rank).map((shard) => shard.suites);
    expect(selected[0]).toEqual(await discoverTestSuites(workspaceRoot, options));
    const names = selected.flat().map((suite) => suite.name);
    expect(names.toSorted()).toEqual(all.map((suite) => suite.name).toSorted());
    expect(new Set(names).size).toBe(all.length);
    for (const shard of selected) {
      expect(shard.length).toBeGreaterThan(0);
      // WebKit's measured p95 slowdown is 1.61x; reserve its full 2-minute warm-up:
      // 11 min * 1.61 + 2 min < the unchanged 20-minute execution budget (#1998).
      const targetMinutes = mode === "webkit" ? options.maxMinutes! * 0.55 : 15;
      const seconds = shard.reduce((sum, suite) => sum + suiteWeight(suite.name, weights, rank), 0);
      // Weights have tenths. Their sum in file order can end a last digit above a plan of exactly the limit.
      expect(Math.round(seconds * 10) / 10).toBeLessThanOrEqual(targetMinutes * 60);
    }
    if (mode === "unit") {
      // One suite as large as the target fills a shard alone and leaves no room for a slow night: @k2b/ui rest was
      // weighted 693 s, ran 1000 s in green runs and stopped its shard at the 20-minute budget (#4386). A suite at the
      // cap still fits the target when it runs as much over its weight as a suite's maximum is over its median run
      // (ui rest 900 -> 1000 s, 1.11x). A larger suite splits into `test:part:*` scripts.
      const heavy = all.filter((suite) => suiteWeight(suite.name, weights) > unitSuiteCapSeconds);
      expect(heavy.map((suite) => suite.name)).toEqual([]);
    }
    if (mode === "integration") {
      // A suite above two thirds of the target leaves a shard no room to balance: Mail as one suite
      // was weighted 13.6 min, took up to 19 min and stopped its shard at the budget (#2055).
      const heavy = all.filter((suite) => suiteWeight(suite.name, weights) > ((shardTargetMinutes() * 2) / 3) * 60);
      expect(heavy.map((suite) => suite.name)).toEqual([]);
    }
    expect(workflow.jobs.gate.needs).toContain(mode);
  });
}

test.each(["ui", "cloud", "docs", "spaces", "notebooks", "core", "grids"])(
  "CI unit shards run every %s test file exactly once, including behavior tests",
  async (workspace) => {
    // The documentation site lies beside the services, so it has no package id.
    const cwd = join(workspaceRoot, workspace === "docs" ? "apps/cloud/docs" : packageDir(workspace));
    const files = await listTestFiles(cwd);
    const { scripts } = z.object({ scripts: z.record(z.string(), z.string()) }).parse(await Bun.file(join(cwd, "package.json")).json());
    const filesForScript = (script: string): string[] => {
      const commands = script.split(" && ").filter((part) => part.startsWith("bun test "));
      expect(commands).toHaveLength(1);
      const command = commands[0];
      if (!command) throw new Error(`missing bun test command: ${script}`);
      // These scripts use paths and ignore patterns. Reject other flags rather than silently losing coverage.
      const args = [...command.matchAll(/'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2]!);
      const paths: string[] = [];
      const ignores: Bun.Glob[] = [];
      for (let index = 2; index < args.length; index += 1) {
        const arg = args[index]!;
        if (arg === "--isolate") continue;
        if (arg === "--path-ignore-patterns") ignores.push(new Bun.Glob(args[++index]!));
        else {
          expect(arg.startsWith("-")).toBeFalse();
          paths.push(arg);
        }
      }
      // Bun resolves ./ paths from cwd; unprefixed arguments filter file names by substring.
      return files.filter(
        (file) =>
          (paths.length === 0 ||
            paths.some((path) =>
              path.startsWith("./") ? file === path.slice(2) || file.startsWith(`${path.slice(2)}/`) : file.includes(path),
            )) &&
          !ignores.some((glob) => glob.match(file)),
      );
    };
    // The filesystem is the coverage contract, including files outside src/ and test/.
    const expected = files;
    const workflow = z
      .object({
        jobs: z.object({
          unit: z.object({
            steps: z.array(z.object({ run: z.string().optional() })),
          }),
        }),
      })
      .parse(Bun.YAML.parse(await Bun.file(join(workspaceRoot, ".github/workflows/ci.yml")).text()));
    const job = workflow.jobs.unit;
    const command = job.steps.find((step) => step.run?.startsWith("bun run test "))?.run;
    if (!command) throw new Error("unit job needs its test runner command");
    // Use the full shard count to cover shared UI, Spaces and Notebooks suites.
    const total = fullCounts.unit;
    const options = parseArgs(
      command
        .replace("${{ matrix.shard }}", "1")
        .replace("${{ strategy.job-total }}", String(total))
        .replace('--workspaces "${{ needs.changes.outputs.workspaces }}"', "--workspaces all")
        .split(" ")
        .slice(3),
    );
    expect(options.integration).toBeFalse();
    expect(Boolean(options.browser)).toBeFalse();
    const shards = await Promise.all(
      Array.from({ length: total }, (_, index) => discoverTestSuites(workspaceRoot, { ...options, shard: { index: index + 1, total } })),
    );
    const suites = shards.flat().filter((suite) => suite.cwd === cwd);
    const selected: string[] = [];
    let packedChecks = 0;
    for (const suite of suites) {
      if (suite.name.endsWith(" behavior")) {
        selected.push(...suite.command.filter((arg) => behaviorTest.test(arg)).map((file) => file.slice(cwd.length + 1)));
        continue;
      }
      const script = scripts[suite.command[2]!];
      if (!script) throw new Error(`missing test part: ${suite.name}`);
      if (script.includes("bun run scripts/check-packed-consumer.ts")) packedChecks += 1;
      selected.push(...filesForScript(script));
    }
    // A package without its own script runs what the runner would start for it.
    const whole = scripts.test ?? `bun test --path-ignore-patterns '${behaviorIgnore.split("=")[1]}'`;
    expect([...filesForScript(whole), ...files.filter((file) => behaviorTest.test(file))].toSorted()).toEqual(expected.toSorted());
    expect(packedChecks).toBe(workspace === "ui" ? 1 : 0);
    expect(selected.toSorted()).toEqual(expected.toSorted());
    expect(new Set(selected).size).toBe(expected.length);
  },
);

test("an observed unit suite above the planning cap warns even when its stored weight still fits", () => {
  expect(unitSuiteCapSeconds).toBe(810);
  // The stale Spaces weight passed the planning guard; its completed queue run exceeded the planning cap.
  expect(504.8).toBeLessThan(unitSuiteCapSeconds);
  expect(unitSuiteTimeNotice("@k2b/cloud-app-spaces", 835.1)).toBe(
    "::warning title=Unit test suite above its size cap::@k2b/cloud-app-spaces took 835.1 s, over the 810 s unit-suite cap; split it into test:part:* scripts and refresh scripts/test-weights.json from CI measurements",
  );
  expect(unitSuiteTimeNotice("@k2b/cloud-app-spaces", 825.8)).toContain("::warning");
  expect(unitSuiteTimeNotice("part at the cap", 810)).toBeUndefined();
  expect(unitSuiteTimeNotice("@k2b/cloud-app-spaces rest", 506.8)).toBeUndefined();
});

test("a suite well above its weight is named, so the weights are refreshed before its shard reaches the budget", () => {
  expect(suiteTimeNotice("@k2b/ui rest", 830, 693)).toBeUndefined();
  expect(suiteTimeNotice("@k2b/ui rest", 1000.2, 692.6)).toBe(
    "::warning title=Test suite above its weight::@k2b/ui rest took 1000.2 s, 1.44x its 692.6 s in scripts/test-weights.json; refresh it with `bun scripts/test-weights.ts --run <id>` or split it",
  );
});

test("an unmeasured heavy suite is named against the estimate used to plan its shard", () => {
  const table = { small: 8, median: 11.6, large: 30 };
  const estimate = suiteWeight("new flow", table);
  expect(suiteTimeNotice("new flow", 13, estimate, false)).toBeUndefined();
  expect(suiteTimeNotice("new flow", 352.8, estimate, false)).toBe(
    "::warning title=Test suite above its weight::new flow took 352.8 s, 30.41x the 11.6 s estimate for this unmeasured suite; refresh it with `bun scripts/test-weights.ts --run <id>` or split it",
  );
});

test("a shard's time asks for fresh weights before it fails", () => {
  expect(shardTimeNotice("shard 1/5", 14.9, 20)).toBeUndefined();
  expect(shardTimeNotice("shard 1/5", 16, undefined)).toBeUndefined();
  const warning = shardTimeNotice("shard 1/5", 15.1, 20);
  expect(warning).toStartWith("::warning title=Test shard above its target::shard 1/5 took 15.1 min");
  expect(warning).toContain("bun scripts/test-weights.ts --run <id>");
  expect(shardTimeNotice("shard 1/5", 20.1, 20)).toStartWith("::error title=Test shard over its time limit::");
  expect(shardTimeNotice("shard 1/15", 10.9, 20, true)).toBeUndefined();
  expect(shardTimeNotice("shard 1/15", 11.1, 20, true)).toContain("above the 11-min target");
});

test("a shard over its budget says how far its suites ran over their weights, so a slow runner reads apart from a heavy suite", () => {
  // Times of a shard that ran out of budget on a slow runner (#5637), next to weights near a healthy run's times:
  // nearly every suite took several times its weight.
  const slowRunner = [
    { name: "chat maintenance", seconds: 54.1, weight: 5.1 },
    { name: "chat discussions", seconds: 49.3, weight: 5.8 },
    { name: "cloud output budget", seconds: 18.9, weight: 1.7 },
    { name: "core database capacity", seconds: 13.7, weight: 1.8 },
    { name: "cloud outgoing mail", seconds: 49.8, weight: 33.4 },
  ];
  expect(shardPaceNotice("shard 3/7", slowRunner, { name: "core scheduling", seconds: 41.6, weight: 6 })).toBe(
    "::notice title=Test shard pace against its weights::shard 3/7: 5 finished suite(s) took 3.89x their weights (186 s for 48 s), median 8.50x, slowest cloud output budget at 11.12x; core scheduling had run 42 s of its 6 s weight. A median far above 1x points at a slow runner; a median near 1x at the slowest suite.",
  );
  // One heavy suite on a healthy runner: the median stays near 1x and the suite is named.
  const heavySuite = [
    { name: "a", seconds: 4.1, weight: 5 },
    { name: "b", seconds: 9.5, weight: 10 },
    { name: "heavy", seconds: 600, weight: 60 },
    { name: "c", seconds: 2.4, weight: 3 },
  ];
  expect(shardPaceNotice("shard 1/7", heavySuite)).toContain(
    "took 7.90x their weights (616 s for 78 s), median 0.82x, slowest heavy at 10.00x.",
  );
  expect(shardPaceNotice("shard 2/7", [], { name: "first", seconds: 1200, weight: 30 })).toBe(
    "::notice title=Test shard pace against its weights::shard 2/7: no suite finished; first had run 1200 s of its 30 s weight. A median far above 1x points at a slow runner; a median near 1x at the slowest suite.",
  );
});

test("a package's test parts run every file: the rest part excludes exactly what the other parts name", async () => {
  for (const [workspace, name] of [
    ["apps/cloud/services/chat", "@k2b/cloud-app-chat"],
    ["packages/cloud", "@k2b/cloud"],
    ["apps/cloud/docs", "@k2b/cloud-docs"],
    ["apps/cloud/services/core", "@k2b/cloud-app-core"],
    ["apps/cloud/services/grids", "@k2b/cloud-app-grids"],
    ["apps/cloud/services/mail", "@k2b/cloud-app-mail"],
    ["apps/cloud/services/notebooks", "@k2b/cloud-app-notebooks"],
    ["apps/cloud/services/spaces", "@k2b/cloud-app-spaces"],
    ["packages/ui", "@k2b/ui"],
  ] as const) {
    const { scripts } = (await Bun.file(join(workspaceRoot, workspace, "package.json")).json()) as { scripts: Record<string, string> };
    const parts = Object.keys(scripts).filter((script) => script.startsWith("test:part:") && script !== "test:part:rest");
    expect(parts.length).toBeGreaterThan(0);
    const directories = parts.flatMap(
      (part) => /test [^&]*'\*\*\/\*\.behavior\.test\.\*' ([^&]+?)\s*$/.exec(scripts[part]!)?.[1]?.split(" ") ?? [],
    );
    expect(directories.length).toBeGreaterThanOrEqual(parts.length);
    // A part names directories, or file prefixes where one directory holds suites of very different sizes (Chat's
    // workspace and panel suites beside its other frontend suites); the rest ignores each, a prefix with its own "*".
    for (const directory of directories) {
      const path = directory.replace(/^\.\//, "");
      // relative to the package, or to the workspace root for a part that runs from there (`--cwd=../..`)
      const folder = [join(workspaceRoot, workspace, path), join(workspaceRoot, path)].some(
        (candidate) => existsSync(candidate) && statSync(candidate).isDirectory(),
      );
      // A part may also name the end of a path, where a route folder with brackets ("[id]") holds its directory.
      // Literal directory names such as [id] must be escaped when used in an ignore glob.
      const literal = path.replace(/[\\*?[\]{}]/g, "\\$&");
      const ignored = [`${literal}${folder ? "/**" : "*"}`, `**/${path}**`];
      expect(ignored.some((pattern) => scripts["test:part:rest"]!.includes(`--path-ignore-patterns '${pattern}'`))).toBeTrue();
    }
    // Every other ignore pattern of the rest part is the behavior-test pattern that all parts share.
    expect(scripts["test:part:rest"]!.match(/--path-ignore-patterns '/g)?.length).toBe(directories.length + 1);
    const suites = await discoverTestSuites(workspaceRoot, { integration: false, filters: [workspace] });
    expect(suites.map((suite) => suite.name)).not.toContain(name);
    expect(suites.map((suite) => suite.name)).toContain(`${name} rest`);
  }
});

test("integration --list prints the exact selection without a target, heavy slot or bootstrap", async () => {
  const args = ["--integration", "--exclude", "grids", "--shard", "2/3", "--list"];
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("CLOUD_TEST_") && key !== "CLOUD_HEAVY_LOCK"),
  );
  const run = Bun.spawnSync(["bun", "--no-env-file", join(workspaceRoot, "scripts/run-tests.ts"), ...args], {
    cwd: workspaceRoot,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(run.exitCode).toBe(0);
  expect(run.stderr.toString()).toBe("");
  const suites = await discoverTestSuites(workspaceRoot, parseArgs(args));
  expect(run.stdout.toString().trim().split("\n")).toEqual(suites.map((suite) => suite.name));
});

test("a process a suite leaves running is named and stopped, so it cannot hold the job's output open (#4748)", async () => {
  // A background process inherits the suite's stdout. GitHub ends a step only when its output closes, so a leftover
  // kept unit (7) running until the 30-minute job timeout although the runner had finished within its budget.
  const marker = "397.25";
  const suite: TestSuite = {
    name: "leaky suite",
    cwd: workspaceRoot,
    command: ["bash", "-c", `sleep ${marker} & echo OWNED_SLEEP_PID=$!`],
  };
  const run = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      "-e",
      `import { runTestCommand } from ${JSON.stringify(join(workspaceRoot, "scripts/run-tests.ts"))};
     process.exitCode = await runTestCommand(${JSON.stringify(suite)}, process.env, 60_000);`,
    ],
    { cwd: workspaceRoot, env: process.env, stdout: "pipe", stderr: "pipe" },
  );
  let leftoverPid: number | undefined;
  let outputClosed = false;
  // Capture identity before EOF, so a broken runner can still be cleaned up when its inherited pipe stays open.
  const stdout = (async () => {
    const decoder = new TextDecoder();
    let output = "";
    for await (const chunk of run.stdout) {
      output += decoder.decode(chunk, { stream: true });
      const match = /OWNED_SLEEP_PID=(\d+)\n/.exec(output);
      if (match) leftoverPid = Number(match[1]);
    }
    return output + decoder.decode();
  })();
  try {
    // This sleep never closes its inherited output itself: EOF proves it no longer holds the job open.
    const closed = Promise.all([stdout, new Response(run.stderr).text(), run.exited]);
    const result = await Promise.race([closed, Bun.sleep(10_000).then(() => "still open" as const)]);
    outputClosed = result !== "still open";
    expect(result).not.toBe("still open");
    const [output, stderr, code] = result as [string, string, number];
    expect(code).toBe(0);
    expect(leftoverPid).toBeGreaterThan(0);
    expect(output).toContain(`OWNED_SLEEP_PID=${leftoverPid}`);
    expect(stderr).toContain("::warning title=Test suite left processes running::leaky suite left 1 process running");
    // ps may see bash before exec, sleep with arguments, or just [sleep]. Identity comes from the owned PID.
    expect(stderr).toMatch(new RegExp(`stopping ${leftoverPid} \\(.+\\)`));
  } finally {
    // Once EOF and runner exit confirm cleanup, the PID can be reused by an unrelated process.
    if (!outputClosed && leftoverPid) {
      try {
        process.kill(leftoverPid, "SIGKILL");
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
      }
    }
    run.kill("SIGKILL");
  }
}, 30_000);

test("an active command fails at its budget instead of waiting for the job timeout", async () => {
  const suite: TestSuite = {
    name: "stalled suite",
    cwd: workspaceRoot,
    command: [process.execPath, "--no-env-file", "-e", "setInterval(() => {}, 1000)"],
  };
  // Capture the expected annotation so a passing regression test does not annotate the CI job as failed.
  const run = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      "-e",
      `import { runTestCommand } from ${JSON.stringify(join(workspaceRoot, "scripts/run-tests.ts"))};
     await runTestCommand(${JSON.stringify(suite)}, process.env, 50);`,
    ],
    { cwd: workspaceRoot, env: process.env, stdout: "pipe", stderr: "pipe" },
  );
  const [code, stderr] = await Promise.all([run.exited, new Response(run.stderr).text()]);
  expect(code).toBe(1);
  expect(stderr).toContain("::error title=Test shard over its time limit::");
  expect(stderr).toContain("test run exceeded its time budget");
  await expect(runTestCommand({ name: "late suite", cwd: workspaceRoot, command: [] }, process.env, 0)).rejects.toThrow("time budget");
}, 30_000);

/** Runs one made-up test file until its time is up and returns everything that it and the runner printed. */
const runOutOfTime = async (
  source: string,
  budgetMs: number,
  command = ["test", "./made-up.test.ts"],
  interrupt?: (run: { kill: (signal: NodeJS.Signals) => void }, ready: Promise<void>) => Promise<void>,
): Promise<{ code: number; output: string }> => {
  const cwd = mkdtempSync(join(tmpdir(), "run-out-of-time-"));
  try {
    writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: { inner: "bun --no-env-file test ./made-up.test.ts" } }));
    writeFileSync(join(cwd, "made-up.test.ts"), `import { afterEach, expect, test } from "bun:test";\n${source}`);
    const suite: TestSuite = { name: "made-up suite", cwd, command: [process.execPath, "--no-env-file", ...command] };
    const run = Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        "-e",
        `import { runTestCommand } from ${JSON.stringify(join(workspaceRoot, "scripts/run-tests.ts"))};
     await runTestCommand(${JSON.stringify(suite)}, process.env, ${budgetMs});`,
      ],
      { cwd: workspaceRoot, env: process.env, stdout: "pipe", stderr: "pipe" },
    );
    const ready = Promise.withResolvers<void>();
    const read = async () => {
      const decoder = new TextDecoder();
      let text = "";
      for await (const chunk of run.stdout) {
        text += decoder.decode(chunk, { stream: true });
        if (text.includes("READY")) ready.resolve();
      }
      return text;
    };
    const [code, stdout, stderr] = await Promise.all([
      run.exited,
      read(),
      new Response(run.stderr).text(),
      interrupt?.(run, ready.promise),
    ]);
    return { code, output: stdout + stderr };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
};
const outOfTime = "::error title=Test shard over its time limit::Time budget exhausted during made-up suite;";
const stopped = "(stopped) made-up suite: the test that was running has no result.";

describe("a suite whose time is up (#7412)", () => {
  // Every case waits for the runner, not for the machine, so they share the time.
  test.concurrent("the test that is running is stopped, not failed, although its browser would close under it", async () => {
    // As Playwright does: the browser is a process of its own, a SIGTERM closes it, and the test process lives on.
    const { code, output } = await runOutOfTime(
      `test("only slow", async () => {
         const browser = Bun.spawn(["sleep", "300"], { detached: true });
         process.on("SIGTERM", () => browser.kill());
         await browser.exited;
         throw new Error("browser has been closed");
       }, 300_000);`,
      1_500,
    );
    expect(code).toBe(1);
    expect(output).toContain(outOfTime);
    expect(output).toContain(stopped);
    expect(output).not.toContain("(fail)");
    expect(output).not.toContain("has been closed");
    const log = output.replace(/^/gm, "2026-12-30T03:00:00Z ").replace(outOfTime, `##[error]${outOfTime.split("::").at(-1)}`);
    expect([...parseCutSuites(`2026-12-30T02:59:00Z === made-up suite ===\n${log}`)]).toEqual([["made-up suite", 60]]);
  }, 60_000);

  test.concurrent("a test that failed before stays failed beside the one that is stopped", async () => {
    const { code, output } = await runOutOfTime(
      `test("finds a fault", () => expect(1).toBe(2));
       test("only slow", () => Bun.sleep(300_000), 300_000);`,
      1_500,
    );
    expect(code).toBe(1);
    expect(output).toContain("(fail) finds a fault");
    expect(output).toContain(stopped);
    expect(output).not.toContain("(fail) only slow");
  }, 60_000);

  test.concurrent("a test that reaches its own limit just before stays failed", async () => {
    const { output } = await runOutOfTime(
      `test("at its limit", () => Bun.sleep(300_000), 1_000);
       test("only slow", () => Bun.sleep(300_000), 300_000);`,
      1_600,
    );
    expect(output).toMatch(/\(fail\) at its limit.*\n\s+\^ this test timed out after 1000ms\./);
    expect(output).toContain(stopped);
  }, 60_000);

  const late: [string, string][] = [
    ["its cleanup", `test("fails late", async () => { try { expect(1).toBe(2); } finally { await Bun.sleep(3_000); } }, 60_000);`],
    ["a hook after it", `afterEach(() => Bun.sleep(3_000), 60_000); test("fails late", () => expect(1).toBe(2));`],
    ["a hook that fails", `afterEach(async () => { await Bun.sleep(3_000); expect(1).toBe(2); }, 60_000); test("fails late", () => {});`],
  ];
  for (const [reason, source] of late) {
    test.concurrent(`a failure that is printed after the time was up, because of ${reason}, stays a failure`, async () => {
      const { code, output } = await runOutOfTime(`${source}\ntest("only slow", () => Bun.sleep(300_000), 300_000);`, 1_500);
      expect(code).toBe(1);
      expect(output).toContain("(fail) fails late");
      expect(output.indexOf(outOfTime)).toBeGreaterThan(-1);
    }, 60_000);
  }

  // Where the kernel hands a core dump to a program, as on GitHub, the crashed process still exists when the runner kills it.
  // Elsewhere it is gone by then. It counts as failed in both cases, also below the `bun run` of a package script.
  const crashes: [string, string[] | undefined][] = [
    ["the process of the suite", undefined],
    ["a process below it", ["run", "inner"]],
  ];
  for (const [which, command] of crashes) {
    test.concurrent(`${which} that crashes after the time was up is not stopped`, async () => {
      const { code, output } = await runOutOfTime(
        `test("crashes", async () => { await Bun.sleep(3_000); process.kill(process.pid, "SIGABRT"); await Bun.sleep(60_000); }, 60_000);`,
        1_500,
        command,
      );
      expect(code).toBe(1);
      expect(output).toMatch(
        /made-up suite (ended by itself with exit code \d+ after its time was up|was crashing when the runner stopped it); it counts as failed\./,
      );
      expect(output).not.toContain("(stopped)");
    }, 60_000);
  }
});

/** The output of a made-up suite as the log of its job, in which one test reached its own limit before. */
const beforeBreakOff = `test("at its limit", () => Bun.sleep(300_000), 1_000);`;
const redBeside = async (source: string, command?: string[]) => {
  const { output } = await runOutOfTime(`${beforeBreakOff}\n${source}`, 2_500, command);
  const log = output.replace(outOfTime, `##[error]${outOfTime.split("::").at(-1)}`);
  const lines = ['$ bun --no-env-file scripts/run-tests.ts --shard "1/1"', "=== made-up suite ===", ...log.split("\n")];
  return { output, others: parseJobLog(lines.map((line) => `2026-12-30T03:00:00Z ${line}`).join("\n")).others };
};

describe("a suite that ends by itself after its time was up (#7412)", () => {
  const leaves: [string, number, string[] | undefined][] = [
    ["exit code 1", 1, undefined],
    ["exit code 1 below bun run", 1, ["run", "inner"]],
    ["exit code 0", 0, undefined],
  ];
  for (const [which, code, command] of leaves) {
    test.concurrent(`a test that ends the process with ${which} leaves results out, and the log shows it`, async () => {
      const { output, others } = await redBeside(
        `test("leaves", async () => { await Bun.sleep(3_000); process.exit(${code}); }, 60_000);
         test("never runs", () => expect(1).toBe(2));`,
        command,
      );
      expect(output).toContain(`made-up suite ended by itself with exit code ${code} after its time was up`);
      expect(output).not.toContain("never runs");
      expect(others).toEqual([
        "The suite made-up suite broke off: 1 test processes started and 0 printed a summary, so results are missing.",
      ]);
    }, 60_000);
  }

  test.concurrent("a suite that finishes in this time has a summary that explains its end", async () => {
    const { output, others } = await redBeside(`test("only slow", () => Bun.sleep(3_000), 60_000);`);
    expect(output).toContain("made-up suite ended by itself with exit code 1 after its time was up");
    expect(others).toEqual([]);
  }, 60_000);
});

describe("a lost result in a suite that was stopped (#7412)", () => {
  /** A job of a slow machine whose last suite is real output, and two green runs in which all tests of that suite pass. */
  const judgeStopped = (output: string, tests: string[]) => {
    const sha = "c".repeat(40);
    const job = (start: string, factor: number, last: string[], ending: string[]) => {
      let at = Date.parse(start);
      const lines: string[] = [];
      const print = (...texts: string[]) => {
        for (const text of texts) lines.push(`${new Date(at).toISOString()} ${text}`);
      };
      print(`[command]/usr/bin/git fetch origin +${sha}:refs/remotes/origin/gh-readonly-queue/main/pr-7-${"b".repeat(40)}`);
      print('$ bun --no-env-file scripts/run-tests.ts --shard "4/9" --workspaces all --max-minutes "20"');
      print("shard 4/9: 2 suites, about 6.7 min by scripts/test-weights.json", "=== other ===", "bun test v1.4.4 (38afee6c8)");
      for (let index = 0; index < 40; index += 1) {
        at += 10_000 * factor;
        print(`(pass) case ${index} [${10_000 * factor}.00ms]`);
      }
      print(
        " 40 pass",
        " 0 fail",
        "Ran 40 tests across 1 file. [400.00s]",
        `=== other: ${400 * factor}s`,
        "=== made-up suite ===",
        ...last,
      );
      print(...ending);
      return parseJobLog(lines.join("\n"));
    };
    const log = output.replaceAll("::group::", "##[group]").replace(outOfTime, `##[error]${outOfTime.split("::").at(-1)}`);
    const file = /^##\[group\].*$/m.exec(log)?.[0];
    const passed = [
      "bun test v1.4.4 (38afee6c8)",
      ...(file ? [file] : []),
      ...tests.map((name) => `(pass) ${name} [20.00ms]`),
      ` ${tests.length} pass`,
      " 0 fail",
      `Ran ${tests.length} tests across 1 file. [1.00s]`,
      "=== made-up suite: 1.0s",
    ];
    const greens = ["01", "02"].map((hour) => ({
      label: `run ${hour}`,
      log: job(`2026-12-30T${hour}:00:00Z`, 1, passed, ["shard 4/9 took 6.7 min (limit 20 min)", "All 2 test suites passed."]),
    }));
    const graph: Graph = new Map(["other", "made-up"].map((name) => [`packages/${name}`, { name, dependsOn: [], references: [] }]));
    return compare({
      commit: sha,
      red: job("2026-12-30T03:00:00Z", 3.5, log.split("\n"), ["##[error]Process completed with exit code 1."]),
      greens,
      change: { files: [".changeset/quiet-cat.md"], graph },
      weights: { browser: {}, unit: {}, integration: {} },
    });
  };

  const fault = `test("fault", () => expect(1).toBe(2));`;
  const rest = `test("passes", () => {}); test("slow", () => Bun.sleep(300_000), 300_000);`;
  // The test process writes its results to the standard error, so the text has to go there to stand before one.
  const cases: [string, string, string, string][] = [
    ["nothing is lost", `test("fault", () => {}); ${rest}`, "(pass) fault", "met"],
    ["a failure at the start of its line", `${fault} ${rest}`, "\n(fail) fault", "not met"],
    [
      "a failure behind text of its cleanup",
      `let hooks = 0; afterEach(() => { if (hooks++ === 0) process.stderr.write("cleaned up"); }); ${fault} ${rest}`,
      "cleaned up(fail) fault",
      "not met",
    ],
    [
      "a failure behind text of a program that the test started",
      `let program; afterEach(() => program?.exited);
       test("fault", () => {
         program = Bun.spawn(["sh", "-c", "sleep 0.2; printf stopping >&2"], { stderr: "inherit" });
         expect(1).toBe(2);
       });
       afterEach(() => { program = undefined; }); ${rest}`,
      "stopping(fail) fault",
      "not met",
    ],
    [
      "a failure that is still cleaning up while another test of its group passes",
      `import { describe } from "bun:test";
       let hooks = 0; afterEach(async () => { if (hooks++ === 0) await Bun.sleep(300_000); }, 300_000);
       describe.concurrent("", () => {
         ${fault} test("passes", () => Bun.sleep(200)); test("slow", () => Bun.sleep(300_000), 300_000);
       });`,
      "error: expect(received).toBe(expected)",
      "not met",
    ],
  ];
  for (const [which, source, printed, verdict] of cases) {
    test.concurrent(`${which}: ${verdict}`, async () => {
      const { output } = await runOutOfTime(source, 2_000);
      expect(output).toContain(printed);
      expect(output).toContain("\n(pass) passes");
      expect(output).toContain(stopped);
      expect(judgeStopped(output, ["fault", "passes", "slow"]).verdict).toBe(verdict as "met");
    }, 60_000);
  }
});

describe("a process that a test starts after the time was up (#7412)", () => {
  const start = (options: string) =>
    `const helper = Bun.spawn(["sleep", "40"], { stdin: "ignore", ${options} }); helper.unref(); console.log("HELPER=" + helper.pid);`;
  const inherited = start('stdout: "inherit", stderr: "inherit"');
  const ownSession = start('stdout: "ignore", stderr: "ignore", detached: true');
  const late = (body: string) => `test("starts it", async () => { await Bun.sleep(2_500); ${body} }, 60_000);`;
  const cases: [string, string, string[]?][] = [
    [
      "with the output of a test process that is killed",
      late(`${inherited} process.kill(process.pid, "SIGKILL"); await Bun.sleep(60_000);`),
    ],
    ["with the output of a suite that passes", late(inherited)],
    ["in the next test", `test("first", () => Bun.sleep(2_500), 60_000); test("starts it", () => { ${inherited} });`],
    ["in a session of its own, right before the suite leaves", late(`${ownSession} process.exit(1);`)],
    ["in a session of its own, below bun run", late(`${ownSession} process.exit(1);`), ["run", "inner"]],
    [
      "in a session of its own, by a process that is gone",
      late(
        `const parent = Bun.spawn([process.execPath, "--no-env-file", "-e", ${JSON.stringify(ownSession)}], { stdout: "inherit", detached: true });
         await parent.exited; process.exit(1);`,
      ),
    ],
  ];
  const running = (pid: number) => {
    const { stdout } = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)], { stdout: "pipe" });
    return stdout.toString().trim() !== "" && !stdout.toString().trim().startsWith("Z");
  };
  const expectEnded = (output: string) => {
    const pid = Number(/HELPER=(\d+)/.exec(output)?.[1]);
    expect(pid).toBeGreaterThan(0);
    const left = running(pid);
    if (left) process.kill(pid, "SIGKILL");
    expect(left).toBeFalse();
  };
  for (const [which, source, command] of cases) {
    test.concurrent(`does not outlive the suite: ${which}`, async () => {
      // The output closes only when the last process that holds it has ended.
      const started = performance.now();
      const { code, output } = await runOutOfTime(source, 1_500, command);
      expect(code).toBe(1);
      expect(output).toContain("made-up suite ended by itself with exit code");
      expect(output).toContain("test run exceeded its time budget");
      expectEnded(output);
      expect(performance.now() - started).toBeLessThan(35_000);
    }, 60_000);
  }

  test.concurrent("does not outlive a run that is interrupted from outside", async () => {
    const source = `test("waits", async () => {
      process.on("SIGTERM", () => { ${ownSession} process.exit(1); });
      console.log("READY");
      await Bun.sleep(60_000);
    }, 60_000);`;
    const { code, output } = await runOutOfTime(source, 50_000, undefined, async (run, ready) => {
      await ready;
      run.kill("SIGTERM");
    });
    expect(code).toBe(1);
    expect(output).toContain("test run interrupted by SIGTERM");
    expectEnded(output);
  }, 60_000);
});

test("deadline cleanup also stops descendants that start a separate session", async () => {
  if (process.platform === "win32") return;
  const leaf = 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);';
  const suite: TestSuite = {
    name: "detached browser fixture",
    cwd: workspaceRoot,
    command: [
      process.execPath,
      "--no-env-file",
      "-e",
      `
      const leaf = Bun.spawn([process.execPath, "--no-env-file", "-e", ${JSON.stringify(leaf)}], {
        detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore",
      });
      leaf.unref();
      console.log("OWNED_LEAF_PID=" + leaf.pid);
      setInterval(() => {}, 1000);`,
    ],
  };
  const run = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      "-e",
      `import { runTestCommand } from ${JSON.stringify(join(workspaceRoot, "scripts/run-tests.ts"))};
     await runTestCommand(${JSON.stringify(suite)}, process.env, 500);`,
    ],
    { cwd: workspaceRoot, env: process.env, stdout: "pipe", stderr: "pipe" },
  );
  const [code, stdout, stderr] = await Promise.all([run.exited, new Response(run.stdout).text(), new Response(run.stderr).text()]);
  const pid = Number(/OWNED_LEAF_PID=(\d+)/.exec(stdout)?.[1]);
  expect(pid).toBeGreaterThan(0);
  try {
    expect(code).toBe(1);
    expect(stderr).toContain("test run exceeded its time budget");
    let alive = true;
    try {
      process.kill(pid, 0);
      if (process.platform === "linux") {
        const stat = await Bun.file(`/proc/${pid}/stat`).text();
        alive = !["Z", "X"].includes(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0]!);
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error && ["ESRCH", "ENOENT"].includes(String(error.code)))) throw error;
      alive = false;
    }
    expect(alive).toBeFalse();
  } finally {
    if (pid) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
      }
    }
  }
}, 30_000);

test("integration NATS housekeeping is stopped by the shard deadline", async () => {
  const sockets = new Set<Socket>();
  // A local broker that accepts the connection but never replies to the NATS handshake.
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing test broker port");
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CLOUD_TEST_")));
    const run = Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        join(workspaceRoot, "scripts/run-tests.ts"),
        "--integration",
        "--filter",
        "widget-timing",
        "--exclude",
        "widget-timing",
        "--max-minutes",
        "0.02",
      ],
      { cwd: workspaceRoot, env: { ...env, CLOUD_TEST_NATS_SERVERS: `nats://127.0.0.1:${address.port}` }, stdout: "pipe", stderr: "pipe" },
    );
    const [code, stderr] = await Promise.all([run.exited, new Response(run.stderr).text()]);
    expect(code).toBe(1);
    expect(stderr).toContain("::error title=Test shard over its time limit::Time budget exhausted during integration NATS housekeeping");
    expect(sockets.size).toBeGreaterThan(0);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}, 30_000);
