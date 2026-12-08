import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { workspacePackages } from "../workspace";
import { codeOnly } from "./background-work";
import { isTestFile, listFiles } from "./files";
import type { Finding, Rule } from "./rule";

/** Lines of `source` that focus a test with `.only` (`test.only`, `it.only.each`, `describe.only`), outside strings. */
export const focusedTests = (source: string): number[] => {
  const code = codeOnly(source);
  return [...code.matchAll(/\b(?:test|it|describe)(?:\.\w+)*\.only\b/g)].map((match) => code.slice(0, match.index).split("\n").length);
};

/**
 * No committed test focuses itself with `.only`: it silently skips the file's other tests, and the guard against memos
 * outside an owner (`packages/ui/test/ownerless-known.ts`) cannot tell such a partial run from a whole one.
 */
export const rule: Rule = {
  name: "test-only",
  description: "No test file focuses a test with .only",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const root of [...workspacePackages(workspaceRoot), "scripts", "tests"])
      for (const file of listFiles(`${workspaceRoot}/${root}`, /\.(?:test|spec)\.tsx?$/).filter(isTestFile))
        for (const line of focusedTests(readFileSync(file, "utf8")))
          findings.push({ file: relative(workspaceRoot, file), line, message: "remove .only; it skips the file's other tests" });
    return findings;
  },
};
