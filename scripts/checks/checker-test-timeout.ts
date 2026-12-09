import { readFileSync } from "node:fs";
import { isTestFile, listFiles, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/** An import of a fixture that starts the real Code checker: its isolate launcher or Core's acceptance checker. */
export const realCheckerImport = /from\s+["'][^"']*\/(?:fixtures\/checker-isolate|code\/acceptance\.test-fixture)["']/;

export const rule: Rule = {
  name: "checker-test-timeout",
  description: "Test files that run the real Code checker set its measured default timeout instead of Bun's 5 s",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const file of listFiles(workspaceRoot, sourceFilePattern).sort()) {
      // Integration files run with the 30 s integration timeout, which is longer.
      if (!isTestFile(file) || /\.integration\.test\.tsx?$/.test(file)) continue;
      const source = readFileSync(file, "utf8");
      if (!realCheckerImport.test(source) || /^setDefaultTimeout\(CHECKER_TEST_TIMEOUT\);$/m.test(source)) continue;
      findings.push({
        file,
        line: 1,
        message:
          "call setDefaultTimeout(CHECKER_TEST_TIMEOUT) from scripts/fixtures/checker-isolate.ts at the top of the file: one real check takes 1 to 3 s, so two checks and a bundle import cross Bun's 5 s default on a loaded runner (#6147)",
      });
    }
    return findings;
  },
};
