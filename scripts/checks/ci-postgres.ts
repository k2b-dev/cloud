import { readFileSync } from "node:fs";
import { join } from "node:path";
import { workflowSchema } from "./ci-gate";
import type { Finding, Rule } from "./rule";

/** Health checks may use pg_isready; manual waits and SQL need the target-ready wrapper. */
export const bypassesPostgresReadiness = (run: string): boolean =>
  /\bdocker\s+exec\b[^\n]*\b(?:psql|pg_isready)\b/.test(run.replace(/\\\r?\n/g, " ").replace(/^\s*#.*$/gm, ""));

export const rule: Rule = {
  name: "ci-postgres",
  description: "manual PostgreSQL waits and commands in CI use the bounded TCP/database-ready psql helper",
  run: async ({ workspaceRoot }) => {
    const file = join(workspaceRoot, ".github/workflows/ci.yml");
    const workflow = workflowSchema.parse(Bun.YAML.parse(readFileSync(file, "utf8")));
    const findings: Finding[] = [];
    for (const [job, { steps }] of Object.entries(workflow.jobs)) {
      for (const step of steps) {
        if (bypassesPostgresReadiness(step.run ?? ""))
          findings.push({ file, message: `${job}: use .github/psql.sh so the target database accepts TCP queries before SQL runs` });
      }
    }
    return findings;
  },
};
