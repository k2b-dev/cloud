import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Finding, Rule } from "./rule";

const workflowSchema = z.object({
  jobs: z.record(
    z.string(),
    z.object({
      steps: z
        .array(
          z.object({
            name: z.string().optional(),
            if: z.union([z.string(), z.boolean()]).optional(),
            "timeout-minutes": z.number().positive().optional(),
          }),
        )
        .default([]),
    }),
  ),
});

/** Job timeouts cancel the job and can lose its test log; cleanup needs its own bound. */
export const cleanupTimeoutFindings = (source: string): string[] => {
  const parsed = workflowSchema.safeParse(Bun.YAML.parse(source));
  if (!parsed.success) return [`unexpected workflow shape:\n${z.prettifyError(parsed.error)}`];
  return Object.entries(parsed.data.jobs).flatMap(([job, { steps }]) =>
    steps.flatMap((step, index) =>
      typeof step.if === "string" && /\b(?:always|failure)\s*\(\s*\)/.test(step.if) && step["timeout-minutes"] === undefined
        ? [`${job}: step ${index + 1}${step.name ? ` (${step.name})` : ""} with always() or failure() needs timeout-minutes`]
        : [],
    ),
  );
};

export const rule: Rule = {
  name: "ci-cleanup-timeouts",
  description: "workflow steps that run after failure or cancellation have their own timeout",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const path of new Bun.Glob(".github/workflows/*.{yml,yaml}").scanSync(workspaceRoot)) {
      const file = join(workspaceRoot, path);
      findings.push(...cleanupTimeoutFindings(readFileSync(file, "utf8")).map((message) => ({ file, message })));
    }
    return findings;
  },
};
