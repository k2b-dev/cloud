import { readFileSync } from "node:fs";
import { join } from "node:path";
import { discoverTestSuites, type TestWeights } from "../run-tests";
import type { Finding, Rule } from "./rule";

/** The integration suites in `names` that `weights` gives no measured time. */
export const unweighted = (names: readonly string[], weights: Readonly<Record<string, number>>): string[] =>
  names.filter((name) => !Object.hasOwn(weights, name));

/**
 * Every integration suite has a measured time in `scripts/test-weights.json`. The shard plan counts a suite without
 * one at the median, so a slow new suite overloads its shard until the time budget ends it with no failing test
 * (#5464). Grids' suites run on their own, outside the shards, as `scripts/test-weights.ts` plans them.
 */
export const rule: Rule = {
  name: "test-weights",
  description: "Every integration suite has a measured weight in scripts/test-weights.json",
  run: async ({ workspaceRoot }) => {
    const file = join(workspaceRoot, "scripts", "test-weights.json");
    const weights: TestWeights = JSON.parse(readFileSync(file, "utf8"));
    const suites = await discoverTestSuites(workspaceRoot, { integration: true, exclude: "grids" });
    return unweighted(
      suites.map((suite) => suite.name),
      weights.integration,
    ).map(
      (name): Finding => ({
        file,
        message: `${name} has no integration weight; after its first CI run, refresh with \`bun scripts/test-weights.ts --run <run id> --mode integration\``,
      }),
    );
  },
};
