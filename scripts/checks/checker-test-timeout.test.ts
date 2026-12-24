import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./checker-test-timeout";

// Built from parts, so the rule does not take this file for a checker test.
const isolate = `import { getCheckerIsolate } from "../../../../scripts/${["fixtures", "checker-isolate"].join("/")}";\n`;
const acceptance = `import { acceptanceChecker } from "../../../../apps/cloud/services/core/src/${["code", "acceptance.test-fixture"].join("/")}";\n`;
const timeout = "setDefaultTimeout(CHECKER_TEST_TIMEOUT);\n";

const findings = async (files: Record<string, string>) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-checker-test-timeout-"));
  try {
    for (const [path, source] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), source);
    }
    const found = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    return found.map((finding) => relative(root, finding.file ?? ""));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("a test file that starts the real checker without the checker timeout is reported", async () => {
  expect(
    await findings({
      "packages/cloud/src/code/one.test.ts": isolate,
      "packages/cloud/src/code/two.test.ts": acceptance,
      "apps/cloud/services/core/src/code/page.browser.test.ts": acceptance,
      "packages/cloud/src/code/commented.test.ts": `${acceptance}// ${timeout}`,
    }),
  ).toEqual([
    "apps/cloud/services/core/src/code/page.browser.test.ts",
    "packages/cloud/src/code/commented.test.ts",
    "packages/cloud/src/code/one.test.ts",
    "packages/cloud/src/code/two.test.ts",
  ]);
});

test("files with the checker timeout, integration files, fixtures and analysis-only tests pass", async () => {
  expect(
    await findings({
      "packages/cloud/src/code/one.test.ts": `${isolate}\n${timeout}`,
      "apps/cloud/services/core/src/code/run.integration.test.ts": acceptance,
      "apps/cloud/services/core/src/code/acceptance.test-fixture.ts": isolate,
      "packages/cloud/src/code/analysis.test.ts": 'import { analyzeCode } from "./checker-analysis";\n',
      "apps/cloud/services/grids/test/code.test.ts": 'import { fixture } from "../src/code-acceptance.test-fixture";\n',
    }),
  ).toEqual([]);
});
