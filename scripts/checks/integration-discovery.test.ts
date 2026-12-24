import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { hiddenGateImports, rule } from "./integration-discovery";

test("a gate imported by its full path is found; a relative path the runner misses is reported with its line", () => {
  expect(hiddenGateImports('import { testFor } from "../../scripts/fixtures/test-infra";')).toEqual([]);
  expect(hiddenGateImports('const { testFor } = await import("./scripts/fixtures/test-infra.ts");')).toEqual([]);
  expect(hiddenGateImports('import { expect } from "bun:test";\nimport { testFor } from "./test-infra";')).toEqual([2]);
  expect(hiddenGateImports('const gate = await import("../fixtures/test-infra.ts");')).toEqual([1]);
  // other modules whose names merely end alike stay out
  expect(hiddenGateImports('import { applyTestRuntimeEnv } from "./test-infra-env";')).toEqual([]);
});

test("reports integration file lists and partial paths in package scripts and accepts discovery commands", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-integration-discovery-"));
  try {
    await mkdir(join(root, "apps/cloud/services/demo"), { recursive: true });
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({
        workspaces: { packages: ["apps/cloud/services/demo"] },
        scripts: { integration: "bun test './tests/nested/health.integration.test.tsx'" },
      }),
    );
    await writeFile(
      join(root, "apps/cloud/services/demo/package.json"),
      JSON.stringify({
        scripts: {
          "test:integration": "FLAG=1 bun test src/health.integration.test.ts && bun test src/other.integration.test.ts",
          partial: "bun test './src/health.integration'",
          noExtension: "bun test src/other.integration.test",
          discover: "bun scripts/test-integration.ts",
          "test:integration:list": "bun scripts/test-integration.ts --list",
          pattern: "bun test '**/*.integration.test.ts'",
          ordinary: "bun test src/parser.test.ts",
          prepare: "bun scripts/seed.integration-data.ts",
        },
      }),
    );
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    expect(findings.map((finding) => relative(root, finding.file!))).toEqual([
      "package.json",
      "apps/cloud/services/demo/package.json",
      "apps/cloud/services/demo/package.json",
      "apps/cloud/services/demo/package.json",
    ]);
    expect(findings[0]?.message).toContain("scripts.integration names integration test files");
    expect(findings[1]?.message).toContain("scripts.test:integration names integration test files");
    expect(findings[2]?.message).toContain("scripts.partial names integration test files");
    expect(findings[3]?.message).toContain("scripts.noExtension names integration test files");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
