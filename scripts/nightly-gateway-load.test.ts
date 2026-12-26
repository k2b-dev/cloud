import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { TEST_TIMEOUT_MS } from "./gateway-load";

const step = z.object({
  run: z.string().optional(),
  uses: z.string().optional(),
  if: z.string().optional(),
  with: z.record(z.string(), z.union([z.string(), z.boolean()])).optional(),
});
test("the nightly comparison has explicit test targets and retains failed measurements before cleanup", () => {
  const workflow = z
    .object({
      jobs: z.object({
        "gateway-load": z.object({
          if: z.string(),
          "timeout-minutes": z.number(),
          env: z.record(z.string(), z.string()),
          steps: z.array(step),
        }),
      }),
    })
    .parse(Bun.YAML.parse(readFileSync(new URL("../.github/workflows/nightly.yml", import.meta.url), "utf8")));
  const job = workflow.jobs["gateway-load"];
  expect(job.if).toBe("github.ref == 'refs/heads/main'");
  // Waiting for images and the comparison fit, with ten minutes for the setup and the upload around them.
  expect(job["timeout-minutes"] * 60_000).toBeGreaterThanOrEqual(TEST_TIMEOUT_MS + 10 * 60_000);
  expect(Object.keys(job.env).sort()).toEqual(["CLOUD_TEST_DATABASE_URL", "CLOUD_TEST_NATS_SERVERS", "CLOUD_TEST_VALKEY_URL"]);
  expect(job.env.CLOUD_TEST_DATABASE_URL).toEndWith("_test");
  const run = job.steps.findIndex((value) => value.run?.includes("test ./scripts/gateway-load.test-fixture.ts"));
  const upload = job.steps.findIndex((value) => value.uses?.startsWith("actions/upload-artifact@"));
  const cleanup = job.steps.findIndex((value) => value.run?.startsWith("docker rm --force --volumes gateway-load-gate-pg"));
  expect(run).toBeGreaterThanOrEqual(0);
  expect(job.steps[run]?.run).toContain("--no-env-file");
  expect(upload).toBeGreaterThan(run);
  expect(job.steps[upload]?.if).toBe("always()");
  expect(job.steps[upload]?.with?.path).toBe(".local/gateway-load-report.json");
  expect(job.steps[upload]?.with?.["include-hidden-files"]).toBe(true);
  expect(cleanup).toBeGreaterThan(upload);
  expect(job.steps[cleanup]?.if).toBe("always()");
});
