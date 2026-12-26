import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";

const fixture = "apps/cloud/services/notebooks/src/frontend/[id]/_components/editor/typing-budget.test-fixture.ts";
const step = z.object({
  run: z.string().optional(),
  "continue-on-error": z.boolean().optional(),
  if: z.string().optional(),
});
const workflow = z.object({
  jobs: z.object({
    "notebook-typing": z.object({
      strategy: z.object({ matrix: z.object({ browser: z.array(z.string()) }) }),
      env: z.object({ TEST_BROWSER: z.string(), TEST_BROWSER_ENDPOINT: z.string() }),
      "continue-on-error": z.boolean().optional(),
      steps: z.array(step),
    }),
  }),
});

test("nightly times keys and clicks in a long note in both engines and fails when a limit fails", () => {
  const nightly = workflow.parse(Bun.YAML.parse(readFileSync(new URL("../.github/workflows/nightly.yml", import.meta.url), "utf8")));
  const job = nightly.jobs["notebook-typing"];
  expect(job.strategy.matrix.browser).toEqual(["chromium", "webkit"]);
  expect(job.env.TEST_BROWSER).toBe("${{ matrix.browser }}");
  expect(job.env.TEST_BROWSER_ENDPOINT).toBe("${{ matrix.browser == 'webkit' && 'ws://127.0.0.1:3333/' || '' }}");
  expect(job["continue-on-error"]).not.toBe(true);
  const benchmark = job.steps.find((step) => step.run === `bun test "./${fixture}"`);
  expect(existsSync(new URL(`../${fixture}`, import.meta.url))).toBe(true);
  expect(benchmark).toBeDefined();
  expect(benchmark?.["continue-on-error"]).not.toBe(true);
  expect(benchmark?.if).toBeUndefined();
  expect(job.steps.findIndex((step) => step.run === "bun run --cwd packages/ui build")).toBeLessThan(job.steps.indexOf(benchmark!));
});
