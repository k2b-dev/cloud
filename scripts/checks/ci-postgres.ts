import { readFileSync } from "node:fs";
import { join } from "node:path";
import { workflowSchema } from "./ci-gate";
import type { Finding, Rule } from "./rule";

/** Health checks may use pg_isready; manual waits and SQL need the target-ready wrapper. */
export const bypassesPostgresReadiness = (run: string): boolean => {
  const commands = run
    .replace(/\\\r?\n/g, " ")
    .replace(/^\s*#.*$/gm, "")
    // A quoted sh -c script is one Docker command even when it spans lines.
    .replace(/'[^']*'|"(?:\\[\s\S]|[^"\\])*"/g, (quoted) => quoted.replace(/\r?\n/g, " "));
  return /\bdocker\s+(?:compose\s+[^\n]*?)?exec\b[^\n]*\b(?:psql(?!\.sh)|pg_isready)\b/.test(commands);
};

export const rule: Rule = {
  name: "ci-postgres",
  description: "manual PostgreSQL waits and Docker/Compose SQL in every workflow use the bounded database-ready psql helper",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const path of new Bun.Glob(".github/workflows/*.{yml,yaml}").scanSync(workspaceRoot)) {
      const file = join(workspaceRoot, path);
      const workflow = workflowSchema.parse(Bun.YAML.parse(readFileSync(file, "utf8")));
      for (const [job, { steps }] of Object.entries(workflow.jobs)) {
        for (const step of steps) {
          if (bypassesPostgresReadiness(step.run ?? ""))
            findings.push({ file, message: `${job}: use .github/psql.sh so the target database accepts TCP queries before SQL runs` });
        }
      }
    }
    return findings;
  },
};
