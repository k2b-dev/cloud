import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Finding, Rule } from "./rule";

const envSchema = z.record(z.string(), z.coerce.string()).default({});

const workflowSchema = z.object({
  env: envSchema,
  jobs: z.record(
    z.string(),
    z.object({
      env: envSchema,
      steps: z
        .array(
          z.object({
            uses: z.string().optional(),
            env: envSchema,
            with: z.record(z.string(), z.unknown()).default({}),
            run: z.string().optional(),
          }),
        )
        .default([]),
    }),
  ),
});

const limits = ["GIT_HTTP_LOW_SPEED_LIMIT", "GIT_HTTP_LOW_SPEED_TIME"];
/** With these, actions/checkout also downloads during steps that it does not retry. */
const laterDownloads = ["filter", "sparse-checkout", "submodules"];

/** A `git fetch`, `pull`, or `clone` in a script that does not run through .github/retry.sh. */
export const downloadsWithoutRetry = (run: string): boolean =>
  run
    .replace(/\\\r?\n/g, " ")
    .replace(/^\s*#.*$/gm, "")
    .split(/\r?\n|&&|\|\||;/)
    .some(
      (command) => /\bgit\s+(?:-\S+\s+(?:[^-\s]\S*\s+)?)*(?:fetch|pull|clone)\b/.test(command) && !command.includes(".github/retry.sh"),
    );

/**
 * Git gives up a download that hardly moves. It only comes anew where something retries it: the fetch
 * of actions/checkout, or .github/retry.sh. Elsewhere both variables are "0", so that nothing is cut.
 */
export const rule: Rule = {
  name: "ci-checkout",
  description: "a slow download of the code is given up and retried: speed limit per workflow, no unretried download",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const path of new Bun.Glob(".github/workflows/*.{yml,yaml}").scanSync(workspaceRoot)) {
      const file = join(workspaceRoot, path);
      const workflow = workflowSchema.parse(Bun.YAML.parse(readFileSync(file, "utf8")));
      let checksOut = false;
      for (const [job, { env, steps }] of Object.entries(workflow.jobs)) {
        for (const step of steps) {
          const stepEnv = { ...env, ...step.env };
          const off = limits.every((name) => stepEnv[name] === "0");
          if (!off && downloadsWithoutRetry(step.run ?? ""))
            findings.push({ file, message: `${job}: run git fetch, pull, and clone through .github/retry.sh` });
          if (!step.uses?.startsWith("actions/checkout@")) continue;
          checksOut = true;
          if (off) continue;
          for (const input of laterDownloads.filter((input) => input in step.with))
            findings.push({
              file,
              message: `${job}: remove \`${input}\` from the checkout, it downloads in a step that nothing retries, or set ${limits.join(" and ")} to "0" for it`,
            });
        }
      }
      const missing = limits.filter((name) => !workflow.env[name]);
      if (checksOut && missing.length)
        findings.push({ file, message: `set ${missing.join(" and ")} in the env of the workflow, as ci.yml does` });
    }
    return findings;
  },
};
