import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { Finding, Rule } from "./rule";

const envSchema = z.record(z.string(), z.coerce.string()).default({});

// Loose, so that the comparison of two checkouts also sees keys that this rule does not know.
const stepSchema = z.looseObject({
  id: z.string().optional(),
  if: z.coerce.string().optional(),
  uses: z.string().optional(),
  env: envSchema,
  with: z.record(z.string(), z.unknown()).default({}),
  run: z.string().optional(),
});
type Step = z.infer<typeof stepSchema>;

const workflowSchema = z.object({
  env: envSchema,
  jobs: z.record(z.string(), z.object({ env: envSchema, steps: z.array(stepSchema).default([]) })),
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

const isCheckout = (step: Step | undefined): step is Step => step?.uses?.startsWith("actions/checkout@") ?? false;

/** The condition of the second checkout: that of the first one, and only after the first one failed. */
const secondCondition = (first: Step): string => {
  const failed = `steps.${first.id}.outcome == 'failure'`;
  // `${{ a }} && b` would be a text, and a text is always true.
  const own = first.if?.replace(/^\$\{\{\s*([^}]*?)\s*\}\}$/, "$1");
  if (own === undefined) return failed;
  return own.includes("||") ? `(${own}) && ${failed}` : `${own} && ${failed}`;
};

/** What is wrong with a checkout and the step behind it, which must be the same checkout once more. */
const secondCheckoutProblems = (first: Step, second: Step | undefined): string[] => {
  if (!isCheckout(second))
    return [
      first["continue-on-error"] === undefined
        ? "add a second checkout directly behind the first one, as ci.yml does"
        : "the checkout has `continue-on-error`, but no second checkout directly behind it, so the job would go on without the code",
    ];
  const keys = [...new Set([...Object.keys(first), ...Object.keys(second)])].filter(
    (key) => !["id", "name", "if", "continue-on-error"].includes(key),
  );
  return [
    ...(first["continue-on-error"] === true
      ? []
      : ["the first checkout needs `continue-on-error: true`, otherwise the second one never runs"]),
    ...(second["continue-on-error"] === undefined
      ? []
      : ["remove `continue-on-error` from the second checkout, the job must fail with it"]),
    ...keys
      .filter((key) => !isDeepStrictEqual(first[key], second[key]))
      .map((key) => `\`${key}\` of the second checkout must be the same as that of the first one`),
    ...(first.id === undefined
      ? ["the first checkout needs an `id` for the condition of the second one"]
      : second.if === secondCondition(first)
        ? []
        : [`the second checkout must have \`if: ${secondCondition(first)}\``]),
  ];
};

/**
 * Git gives up a download that hardly moves. It only comes anew where something retries it: the fetch
 * of actions/checkout, or .github/retry.sh. Elsewhere both variables are "0", so that nothing is cut.
 * When every attempt of a checkout was given up, a second step with the same inputs tries again.
 */
export const rule: Rule = {
  name: "ci-checkout",
  description:
    "a slow download of the code is given up and retried: speed limit per workflow, no unretried download, a second step for each checkout",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const path of new Bun.Glob(".github/workflows/*.{yml,yaml}").scanSync(workspaceRoot)) {
      const file = join(workspaceRoot, path);
      const workflow = workflowSchema.parse(Bun.YAML.parse(readFileSync(file, "utf8")));
      let checksOut = false;
      for (const [job, { env, steps }] of Object.entries(workflow.jobs)) {
        let second: Step | undefined;
        for (const [index, step] of steps.entries()) {
          const stepEnv = { ...env, ...step.env };
          const off = limits.every((name) => stepEnv[name] === "0");
          if (!off && downloadsWithoutRetry(step.run ?? ""))
            findings.push({ file, message: `${job}: run git fetch, pull, and clone through .github/retry.sh` });
          if (!isCheckout(step)) continue;
          checksOut = true;
          if (!off)
            for (const input of laterDownloads.filter((input) => input in step.with))
              findings.push({
                file,
                message: `${job}: remove \`${input}\` from the checkout, it downloads in a step that nothing retries, or set ${limits.join(" and ")} to "0" for it`,
              });
          if (step === second) continue;
          // Where both limits are "0", no attempt is given up as too slow, so one checkout is enough.
          if (off && step["continue-on-error"] === undefined) continue;
          const next = steps[index + 1];
          if (isCheckout(next)) second = next;
          findings.push(...secondCheckoutProblems(step, next).map((message) => ({ file, message: `${job}: ${message}` })));
        }
      }
      const missing = limits.filter((name) => !workflow.env[name]);
      if (checksOut && missing.length)
        findings.push({ file, message: `set ${missing.join(" and ")} in the env of the workflow, as ci.yml does` });
    }
    return findings;
  },
};
