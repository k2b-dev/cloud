import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { z } from "zod";

const step = z.object({
  run: z.string().optional(),
  "continue-on-error": z.boolean().optional(),
  if: z.string().optional(),
});
const workflow = z.object({
  jobs: z.object({
    "virtual-list": z.object({
      strategy: z.object({ matrix: z.object({ browser: z.array(z.string()) }) }),
      env: z.object({ TEST_BROWSER: z.string(), TEST_BROWSER_ENDPOINT: z.string() }),
      "continue-on-error": z.boolean().optional(),
      steps: z.array(step),
    }),
  }),
});

test("nightly measures virtual scroll in both engines and fails when its budget fails", () => {
  const nightly = workflow.parse(Bun.YAML.parse(readFileSync(new URL("../.github/workflows/nightly.yml", import.meta.url), "utf8")));
  const job = nightly.jobs["virtual-list"];
  expect(job.strategy.matrix.browser).toEqual(["chromium", "webkit"]);
  expect(job.env.TEST_BROWSER).toBe("${{ matrix.browser }}");
  expect(job.env.TEST_BROWSER_ENDPOINT).toBe("${{ matrix.browser == 'webkit' && 'ws://127.0.0.1:3333/' || '' }}");
  expect(job["continue-on-error"]).not.toBe(true);
  const benchmark = job.steps.find((step) => step.run === "bun test ./packages/ui/test/virtual-list-benchmark.test-fixture.ts");
  expect(benchmark).toBeDefined();
  expect(benchmark?.["continue-on-error"]).not.toBe(true);
  expect(benchmark?.if).toBeUndefined();
  expect(job.steps.findIndex((step) => step.run === "bun run --cwd packages/ui build")).toBeLessThan(job.steps.indexOf(benchmark!));
});
