import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { z } from "zod";

const step = z.object({
  run: z.string().optional(),
  "continue-on-error": z.boolean().optional(),
  if: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
});
const workflow = z.object({
  jobs: z.object({
    "virtual-list": z.object({
      strategy: z.object({ matrix: z.object({ browser: z.array(z.string()) }) }),
      env: z.object({ TEST_BROWSER: z.string(), TEST_BROWSER_ENDPOINT: z.string() }),
      "continue-on-error": z.boolean().optional(),
      if: z.string().optional(),
      "timeout-minutes": z.number(),
      steps: z.array(step),
    }),
  }),
});

test("nightly compares virtual scroll with the reference in both engines, and a failure counts", () => {
  const nightly = workflow.parse(Bun.YAML.parse(readFileSync(new URL("../.github/workflows/nightly.yml", import.meta.url), "utf8")));
  const job = nightly.jobs["virtual-list"];
  expect(job.strategy.matrix.browser).toEqual(["chromium", "webkit"]);
  expect(job.env.TEST_BROWSER).toBe("${{ matrix.browser }}");
  expect(job.env.TEST_BROWSER_ENDPOINT).toBe("${{ matrix.browser == 'webkit' && 'ws://127.0.0.1:3333/' || '' }}");
  expect(job["continue-on-error"]).not.toBe(true);
  expect(job.if).toBeUndefined();
  expect(job["timeout-minutes"]).toBeLessThanOrEqual(30);

  const at = (name: string, found: (run: string) => boolean) => {
    const index = job.steps.findIndex((step) => step.run !== undefined && found(step.run));
    expect(index, name).toBeGreaterThanOrEqual(0);
    expect(job.steps[index]?.["continue-on-error"], name).not.toBe(true);
    expect(job.steps[index]?.if, name).toBeUndefined();
    return index;
  };
  const ownBuild = at("build of the current state", (run) => run === "bun run --cwd packages/ui build");
  const referenceBuild = at("build of the reference", (run) => run.includes("virtual-list-comparison.ts"));
  const comparison = at("comparison", (run) => run === "bun test ./packages/ui/test/virtual-list-benchmark.test-fixture.ts");
  expect(ownBuild).toBeLessThan(comparison);
  expect(referenceBuild).toBeLessThan(comparison);

  // both states are complete, each in its own folder, and the measurement gets the folder that was built
  const build = job.steps[referenceBuild]!;
  expect(build.run?.trim().split("\n")).toEqual([
    "set -euo pipefail",
    `reference=$(bun -e 'console.log((await import("./packages/ui/test/virtual-list-comparison.ts")).reference)')`,
    '.github/retry.sh timeout 120s git fetch --no-tags --depth 1 origin "$reference"',
    'git worktree add --detach "$VIRTUAL_LIST_REFERENCE" "$reference"',
    'bun "$VIRTUAL_LIST_REFERENCE/scripts/ci-install.ts"',
    'bun run --cwd "$VIRTUAL_LIST_REFERENCE/packages/ui" build',
  ]);
  expect(build.env).toEqual({ VIRTUAL_LIST_REFERENCE: "${{ runner.temp }}/virtual-list-reference" });
  expect(job.steps[comparison]?.env).toEqual(build.env);
});

test("the measurement runs the whole comparison job with the real browser, and leaves nothing out", () => {
  const fixture = readFileSync(new URL("../packages/ui/test/virtual-list-benchmark.test-fixture.ts", import.meta.url), "utf8");
  // What the job builds, checks and compares is held by virtual-list-comparison.test.ts. Here is how the fixture hands it over.
  for (const line of [
    "  folders: () => ({ current: ownFolder, reference: referenceFolder() }),",
    "  build: buildList,",
    "  measure: timeScroll,",
    "  job.finish(notes, (markdown) => {",
    "for (const { name, run, timeout } of job.tests) test(name, run, timeout);",
  ])
    expect(fixture.split("\n")).toContain(line);
});
