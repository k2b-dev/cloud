import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { listFiles } from "./files";
import type { Finding, Rule } from "./rule";

const workflowSchema = z.object({
  jobs: z.record(z.string(), z.object({ steps: z.array(z.object({ run: z.string().optional() })).default([]) })),
});

/**
 * release.yml checks out the release commit, which can predate the install
 * action when an older release is finished again, so it keeps `bun ci`.
 */
const exempt = new Set(["release.yml"]);

/** Workflows and images use the same bounded installer. */
export const rule: Rule = {
  name: "ci-install",
  description: "workflow and Dockerfile dependency installs use the bounded installer",
  run: async ({ workspaceRoot }) => {
    const directory = join(workspaceRoot, ".github", "workflows");
    const findings: Finding[] = [];
    for (const name of readdirSync(directory)
      .filter((name) => name.endsWith(".yml") && !exempt.has(name))
      .sort()) {
      const file = join(directory, name);
      const text = readFileSync(file, "utf8");
      const parsed = workflowSchema.safeParse(Bun.YAML.parse(text));
      if (!parsed.success) {
        findings.push({ file, message: `unexpected workflow shape:\n${z.prettifyError(parsed.error)}` });
        continue;
      }
      for (const [id, job] of Object.entries(parsed.data.jobs)) {
        let cursor = Math.max(0, text.indexOf(`\n  ${id}:`));
        for (const step of job.steps) {
          if (step.run === undefined) continue;
          const runStart = /\brun:/.exec(text.slice(cursor));
          if (runStart) cursor += runStart.index + runStart[0].length;
          for (const match of step.run.matchAll(/\bbun\s+(?:ci|install)\b/g)) {
            const index = text.indexOf(match[0], cursor);
            findings.push({
              file,
              line: text.slice(0, index === -1 ? cursor : index).split("\n").length,
              message: `${match[0]} bypasses the bounded install and cache; use ./.github/actions/install`,
            });
            if (index !== -1) cursor = index + match[0].length;
          }
        }
      }
    }
    for (const file of listFiles(workspaceRoot, /^(?:Dockerfile(?:\..+)?|.+\.Dockerfile)$/).sort()) {
      const text = readFileSync(file, "utf8");
      for (const instruction of text.matchAll(/^RUN\b(?:[^\n]*\\\r?\n)*[^\n]*/gim)) {
        // Join continued shell commands and JSON exec-form tokens. Comments outside
        // RUN are not commands and must not make an otherwise bounded image fail.
        const command = instruction[0].replace(/\\\r?\n/g, " ").replace(/["',\[\]]/g, " ");
        for (const match of command.matchAll(/\bbun\s+(?:ci|install)\b/g)) {
          findings.push({
            file,
            line: text.slice(0, instruction.index).split("\n").length,
            message: `${match[0]} bypasses the image install bound; copy scripts/ci-install.ts and run bun scripts/ci-install.ts --image instead`,
          });
        }
      }
    }
    return findings;
  },
};
