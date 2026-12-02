import { readFileSync } from "node:fs";
import { join } from "node:path";
import { integrationImport } from "../run-tests";
import { workspacePackages } from "../workspace";
import { isTestFile, listFiles, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

// A static `from "…"` or dynamic `import("…")` of the test gate, by any relative path.
const gateImport = /(?:\bfrom\s*|\bimport\(\s*)["']([^"']*\btest-infra(?:\.ts)?)["']/g;

/**
 * Lines of `source` that import the test gate by a path `bun run test --integration` does not recognize. The runner
 * finds an integration file by the text `scripts/fixtures/test-infra`, so a test that gates itself through
 * `./test-infra` skips in every ordinary run and is never started with its infrastructure.
 */
export const hiddenGateImports = (source: string): number[] =>
  [...source.matchAll(gateImport)]
    .filter((match) => !integrationImport.test(match[1] ?? ""))
    .map((match) => source.slice(0, match.index).split("\n").length);

export const rule: Rule = {
  name: "integration-discovery",
  description: "Test files import the test gate by a path the integration runner finds, so no gated test silently never runs",
  run: async ({ workspaceRoot }) => {
    const roots = [...workspacePackages(workspaceRoot), "tests", "scripts"].map((path) => join(workspaceRoot, path));
    const findings: Finding[] = [];
    // The rules' own tests hold sample imports as text; they are not gated tests.
    const rules = join(workspaceRoot, "scripts", "checks");
    for (const file of roots
      .flatMap((root) => listFiles(root, sourceFilePattern))
      .filter((path) => isTestFile(path) && !path.startsWith(`${rules}/`))
      .sort()) {
      for (const line of hiddenGateImports(readFileSync(file, "utf8"))) {
        findings.push({
          file,
          line,
          message:
            'import the gate as "…/scripts/fixtures/test-infra" (the full path); `bun run test --integration` finds integration files by that text and never starts this one otherwise',
        });
      }
    }
    return findings;
  },
};
