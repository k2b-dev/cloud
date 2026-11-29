import { expect, test } from "bun:test";
import { join } from "node:path";
import { affectedWorkspaces, fullSetWorkspaces, fullShards, shardsFor, workspaceGraph } from "./affected-workspaces";
import { parseArgs, planShards, selectSuites, shardTargetMinutes, type TestSuite } from "./run-tests";
import committedWeights from "./test-weights.json";
import { workspaceRoot } from "./workspace";

type Node = { name: string; dependsOn: string[]; references: string[] };
const graphOf = (nodes: Record<string, Partial<Node>>) =>
  new Map(
    Object.entries(nodes).map(([dir, node]) => [
      dir,
      { name: node.name ?? dir, dependsOn: node.dependsOn ?? [], references: node.references ?? [] },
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

test("a shared workspace or a path outside every workspace selects the full set", () => {
  for (const file of [
    "packages/ui/src/x.ts",
    "scripts/run-tests.ts",
    "scripts/checks/x.ts",
    "bun.lock",
    "styles.css",
    ".github/workflows/ci.yml",
    "tests/a.test.ts",
    "packages/a",
  ])
    expect(affectedWorkspaces(["packages/e/x.ts", file], graph)).toBe("all");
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

test("the full set keeps today's shard counts; a selection plans the fewest shards that fit the target", () => {
  const weights = {
    unit: { "@x/a": 600, "@x/a behavior": 500, "@x/b": 900, "@x/e": 60, "workspace root scripts": 100 },
    browser: {},
    integration: {},
  };
  const named = graphOf({ "packages/a": { name: "@x/a" }, "packages/b": { name: "@x/b" }, "packages/e": { name: "@x/e" } });
  expect(shardsFor("unit", "all", named, weights)).toEqual(Array.from({ length: fullShards.unit }, (_, index) => index + 1));
  // The root suites run in every selection.
  expect(shardsFor("unit", ["packages/e"], named, weights)).toEqual([1]);
  // 900, 600 + 500 and 100 s: two shards would put 1,100 s on one, above the 15-min target; three fit.
  expect(shardsFor("unit", ["packages/a", "packages/b"], named, weights)).toEqual([1, 2, 3]);
  expect(shardsFor("unit", ["packages/b"], named, weights)).toEqual([1, 2]);
});

test("the real graph plans shards that fit the target for every single workspace", () => {
  const real = workspaceGraph();
  for (const dir of real.keys()) {
    const selected = affectedWorkspaces([`${dir}/x`], real);
    if (selected === "all") {
      expect(fullSetWorkspaces).toContain(dir);
      continue;
    }
    expect(selected).toContain(dir);
    for (const kind of ["unit", "webkit", "integration"] as const) {
      const shards = shardsFor(kind, selected, real);
      expect(shards.length).toBeGreaterThan(0);
      expect(shards.length).toBeLessThanOrEqual(fullShards[kind]);
    }
  }
});

test("the runner keeps only the selected workspaces and the root suites, and `all` keeps every suite", () => {
  const suite = (dir: string): TestSuite => ({ name: dir, cwd: join(workspaceRoot, dir), command: [] });
  const suites = ["packages/mail", "packages/mailbox", "packages/chat", "tests", "scripts"].map(suite);
  const names = (args: string[]) => selectSuites(suites, parseArgs(args), workspaceRoot).map((item) => item.name);
  expect(names(["--workspaces", "packages/mail"])).toEqual(["packages/mail", "tests", "scripts"]);
  expect(names(["--workspaces", "packages/mail packages/chat"])).toEqual(["packages/mail", "packages/chat", "tests", "scripts"]);
  expect(names(["--workspaces", "all"])).toEqual(suites.map((item) => item.name));
  expect(() => parseArgs(["--workspaces"])).toThrow();
});

test("a planned selection fits its shards the same way the runner splits it", () => {
  const real = workspaceGraph();
  const selected = affectedWorkspaces(["packages/mail/src/x.ts"], real);
  if (selected === "all") throw new Error("Mail is not a shared workspace");
  const { unit } = committedWeights;
  const names = selected.map((dir) => real.get(dir)!.name);
  const owned = Object.keys(unit)
    .filter((name) => name.startsWith("workspace root ") || names.some((own) => name === own || name.startsWith(`${own} `)))
    .map((name) => ({ name, cwd: "", command: [] }));
  const count = shardsFor("unit", selected, real).length;
  expect(Math.max(...planShards(owned, count, unit).map((shard) => shard.seconds))).toBeLessThanOrEqual(shardTargetMinutes() * 60);
});
