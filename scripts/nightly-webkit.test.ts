import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { jobMode } from "./test-weights";

const job = z.object({
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  if: z.string().optional(),
  uses: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
  outputs: z.record(z.string(), z.string()).optional(),
  "continue-on-error": z.unknown().optional(),
  steps: z
    .array(
      z.object({
        id: z.string().optional(),
        if: z.string().optional(),
        "continue-on-error": z.unknown().optional(),
        uses: z.string().optional(),
        run: z.string().optional(),
        with: z.unknown().optional(),
      }),
    )
    .default([]),
});
const read = (name: string) =>
  z
    .object({ jobs: z.record(z.string(), job) })
    .parse(Bun.YAML.parse(readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8"))).jobs;
const nightly = read("nightly.yml");
const shared = read("webkit.yml");

test("the nightly run tests everything in WebKit, because the merge queue of main does not (#7841)", () => {
  // No condition and no continue-on-error: the job runs every night, and a red shard makes the run red.
  expect(nightly.webkit).toEqual({
    needs: "webkit-plan",
    uses: "./.github/workflows/webkit.yml",
    with: { shards: "${{ needs.webkit-plan.outputs.shards }}", workspaces: "${{ needs.webkit-plan.outputs.workspaces }}" },
    steps: [],
  });
  const plan = nightly["webkit-plan"]!;
  expect(plan.outputs).toEqual({ shards: "${{ steps.plan.outputs.webkitshards }}", workspaces: "${{ steps.plan.outputs.workspaces }}" });
  expect(plan.steps.find(({ id }) => id === "plan")?.run).toContain("bun scripts/affected-workspaces.ts --all | tee -a");
});

test("no condition skips the WebKit tests, and a failure of them or of their plan makes the run red", () => {
  const plan = nightly["webkit-plan"]!;
  const shard = shared.webkit!;
  for (const job of [plan, shard]) {
    expect(job.if).toBeUndefined();
    expect(job["continue-on-error"]).toBeUndefined();
  }
  const mayNotCount = ({ steps }: typeof shard) =>
    steps.flatMap((step, index) => (step.if !== undefined || step["continue-on-error"] !== undefined ? [index] : []));
  // Only the two checkouts, which the `ci-checkout` rule checks, and the clean-up behind the tests.
  expect(mayNotCount(plan)).toEqual([0, 1]);
  expect(mayNotCount(shard)).toEqual([0, 1, shard.steps.length - 1]);
  expect(shard.steps.at(-2)).toEqual({
    run: 'bun run test --browser --shard ${{ matrix.shard }}/${{ strategy.job-total }} --workspaces "${{ inputs.workspaces }}" --max-minutes 20',
  });
});

test("the shards test the commit that the run was started for, with the UI that the same run built", () => {
  const steps = [...nightly["webkit-plan"]!.steps, ...shared.webkit!.steps];
  const checkouts = steps.filter(({ uses }) => uses?.startsWith("actions/checkout@"));
  expect(checkouts).toHaveLength(4);
  // Without a `ref`, actions/checkout takes the commit of the run, also for a line.
  for (const checkout of checkouts) expect(checkout.with).toBeUndefined();
  for (const jobs of [nightly["webkit-plan"]!, read("ci.yml").setup!, shared.webkit!])
    expect(jobs.steps.find(({ uses }) => /^actions\/(?:upload|download)-artifact@/.test(uses ?? ""))?.with).toMatchObject({
      name: "ui-dist",
    });
});

test("ci.yml calls the same shards with its own selection, and the importer of test times knows their jobs by name", () => {
  const { webkit, changes } = read("ci.yml");
  expect(webkit?.uses).toBe(nightly.webkit!.uses!);
  // A wrong value would test only a part in WebKit, and `gate` sees only that all shards are green.
  expect(webkit?.with).toEqual({
    shards: "${{ needs.changes.outputs.webkitshards }}",
    workspaces: "${{ needs.changes.outputs.workspaces }}",
  });
  expect(changes?.outputs).toMatchObject({
    webkitshards: "${{ steps.filter.outputs.webkitshards }}",
    workspaces: "${{ steps.filter.outputs.workspaces }}",
  });
  // GitHub shows a job of a called workflow as `<calling job> / <called job>`.
  expect(Object.keys(shared)).toEqual(["webkit"]);
  expect(jobMode("webkit / webkit (1)")).toBe("browser");
});
