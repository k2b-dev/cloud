import { expect, test } from "bun:test";
import { join } from "node:path";
import { z } from "zod";
import { check, measure, usualMs } from "./runner-speed";
import { workspaceRoot } from "./workspace";

const judge = async (times: () => Promise<number[]>) => {
  const lines: string[] = [];
  return { code: await check(times, (line) => lines.push(line)), output: lines.join("\n") };
};

// The setup of a job is no input: a slow checkout or download can reach the verdict only if it also slows the calculation.
const cases: [string, number[], 0 | 1, string][] = [
  ["only the network is slow", [1.1, 1, 1, 1.05, 1], 0, "Runner speed: 1.00 times the usual time"],
  ["one round stalls", [1, 1, 40, 1, 1], 0, "Runner speed: 1.00 times the usual time"],
  ["every round but one stalls", [9, 9, 1.4, 9, 9], 0, "Runner speed: 1.40 times the usual time"],
  ["just below the limit", [2.99, 3, 3, 3, 3], 0, "Runner speed: 2.99 times the usual time"],
  ["everything exactly three times slower", [3, 3, 3, 3, 3], 1, "This runner is 3.0 times slower than usual, so no suite runs."],
  ["everything far slower", [4.6, 5, 4.7, 4.8, 6], 1, "This runner is 4.6 times slower than usual, so no suite runs."],
];
for (const [name, factors, code, line] of cases) {
  test(`${name}: ${code ? "the job stops" : "the tests run"}`, async () => {
    const result = await judge(async () => factors.map((factor) => factor * usualMs));
    expect(result.code).toBe(code);
    expect(result.output).toContain(line);
    expect(result.output).toStartWith("Runner speed: ");
    expect(result.output.includes("::error")).toBe(code === 1);
  });
}

test("five rounds are measured, and a round that fails or never ends gives no verdict", async () => {
  expect(await measure(["true"])).toHaveLength(5);
  const failed = await judge(() => measure(["false"]));
  expect(failed).toEqual({
    code: 0,
    output: expect.stringContaining("Runner speed: not measured, so the tests run. Reason: round 1 of 5 ended with exit codes 1"),
  });
  const hung = await judge(() => measure(["sleep", "300"], 200));
  expect(hung).toEqual({ code: 0, output: expect.stringContaining("Reason: round 1 of 5 did not end within 0.2 s") });
  const missing = await judge(() => measure(["/no-such-program"]));
  expect(missing).toEqual({ code: 0, output: expect.stringContaining("Runner speed: not measured, so the tests run.") });
}, 30_000);

test("each job with many suites measures its machine right before its first test", async () => {
  const job = z.object({ steps: z.array(z.looseObject({ run: z.string().optional() })) });
  const read = async (name: string) => Bun.YAML.parse(await Bun.file(join(workspaceRoot, ".github/workflows", name)).text());
  const { jobs } = z.object({ jobs: z.object({ unit: job, integration: job, grids: job }) }).parse(await read("ci.yml"));
  // ci.yml and nightly.yml both start the WebKit shards from this file.
  const shared = z.object({ jobs: z.object({ webkit: job }) }).parse(await read("webkit.yml"));
  for (const { steps } of Object.values({ ...jobs, ...shared.jobs })) {
    const tests = steps.findIndex((step) => /^bun run (test|--cwd \S+ test:all) /.test(step.run ?? ""));
    expect(tests).toBeGreaterThan(0);
    // A condition or `continue-on-error` on the step would let the tests run after a stop.
    expect(steps[tests - 1]).toEqual({
      name: "Stop when this machine is far too slow",
      run: "bun --no-env-file scripts/runner-speed.ts",
    });
    expect(steps[tests]!.if).toBeUndefined();
  }
});
