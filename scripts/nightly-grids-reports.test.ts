import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { z } from "zod";

const step = z.object({
  run: z.string().optional(),
  uses: z.string().optional(),
  if: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  with: z.record(z.string(), z.string()).optional(),
});
const workflow = z.object({ jobs: z.object({ grids: z.object({ env: z.record(z.string(), z.string()), steps: z.array(step) }) }) });

for (const name of ["ci", "nightly"]) {
  test(`${name} runs Grids certification against the isolated object store and removes it afterwards`, () => {
    const yaml = readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8");
    const { env, steps } = workflow.parse(Bun.YAML.parse(yaml)).jobs.grids;
    expect(env.CLOUD_TEST_S3_ENDPOINT).toBe("http://127.0.0.1:3900");
    expect(env.CLOUD_TEST_S3_BUCKET).toBe("cloud-test");
    for (const key of ["ACCESS_KEY_ID", "SECRET_ACCESS_KEY", "REGION"]) expect(env[`CLOUD_TEST_S3_${key}`]).toBeTruthy();
    const start = steps.findIndex((step) => step.run?.includes("docker compose -f scripts/fixtures/compose.test-s3.yml up -d --wait"));
    const verify = steps.findIndex((step) => step.run?.startsWith("bun run --cwd apps/cloud/services/grids test:all"));
    const stop = steps.findIndex((step) => step.run?.includes("docker compose -f scripts/fixtures/compose.test-s3.yml down --volumes"));
    expect(start).toBeGreaterThanOrEqual(0);
    expect(verify).toBeGreaterThan(start);
    expect(stop).toBeGreaterThan(verify);
    expect(steps[stop]?.if).toBe("always()");
  });
}

test("Nightly preserves the failed Grids certification process logs and JUnit reports", () => {
  const nightly = workflow.parse(Bun.YAML.parse(readFileSync(new URL("../.github/workflows/nightly.yml", import.meta.url), "utf8")));
  const steps = nightly.jobs.grids.steps;
  const verify = steps.findIndex((step) => step.run === "bun run --cwd apps/cloud/services/grids test:all");
  expect(verify).toBeGreaterThanOrEqual(0);
  const reports = steps[verify]?.env?.GRIDS_VERIFY_REPORTS_DIR;
  expect(reports).toBe("${{ runner.temp }}/grids-certification");
  const upload = steps.findIndex((step) => step.uses?.startsWith("actions/upload-artifact@"));
  expect(upload).toBeGreaterThan(verify);
  expect(steps[upload]?.if).toBe("failure()");
  expect(steps[upload]?.with?.path).toBe(reports);
  expect(steps[upload]?.with?.name).toContain("${{ github.run_id }}");
  expect(steps[upload]?.with?.name).toContain("${{ github.run_attempt }}");
  const cleanup = steps.findIndex((step) => step.run?.includes("docker rm --force grids-postgres grids-nats"));
  expect(cleanup).toBeGreaterThan(upload);
  expect(steps[cleanup]?.if).toBe("always()");
});

test("Nightly installs Chromium before Grids certification starts its browser suites", () => {
  const nightly = workflow.parse(Bun.YAML.parse(readFileSync(new URL("../.github/workflows/nightly.yml", import.meta.url), "utf8")));
  const steps = nightly.jobs.grids.steps;
  const install = steps.findIndex((step) => step.run === "./apps/cloud/services/grids/node_modules/.bin/playwright install chromium");
  const verify = steps.findIndex((step) => step.run === "bun run --cwd apps/cloud/services/grids test:all");
  expect(install).toBeGreaterThanOrEqual(0);
  expect(verify).toBeGreaterThan(install);
});
