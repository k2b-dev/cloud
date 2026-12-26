import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { inPackageFolder, packageDir, packageIds } from "../workspace";
import { isTestFile, listFiles, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/** Repository-relative paths that may read the process environment directly. */
const allowed: RegExp[] = [
  // Test-only helpers follow the same environment contract as their parent tests.
  /\.test-fixture\.tsx?$/,
  /^packages\/cloud\/src\/config\/env\.ts$/,
  /^packages\/cloud\/src\/config\/define-env\.ts$/,
  /^(?:packages|apps\/cloud\/services)\/[^/]+\/src\/env\.ts$/,
  /^apps\/speedtest\/src\/env\.ts$/,
  /^apps\/cloud\/cli\/src\/config\.ts$/,
  // Standalone libraries without the Cloud config registry.
  /^packages\/ui\//,
  /^packages\/ssr\//,
  /^packages\/stdlib\//,
  // Operator verification tools that run against a live installation, not application runtime.
  /^apps\/cloud\/services\/oauth\/src\/verification\//,
  // Test-only worker process; the parent test passes its targets explicitly.
  /^apps\/cloud\/services\/grids\/src\/service\/document-zip-crash\.worker\.ts$/,
  // Browser-safe module with zero imports; must not pull the registry's schema dependency.
  /^packages\/cloud\/src\/desktop\/index\.ts$/,
  // Whole-environment passthrough to child processes and OS conventions (PATH, EDITOR, VISUAL).
  /^apps\/cloud\/services\/assistant\/src\/cli\/local-bash\.ts$/,
  /^apps\/cloud\/services\/assistant\/src\/cli\/text-editor\.ts$/,
  // Locates cld's own configuration (XDG_CONFIG_HOME, CLD_CONFIG) so local file access can refuse it.
  /^apps\/cloud\/services\/assistant\/src\/cli\/local-paths\.ts$/,
  // Slice 7 removes the legacy URL rewrite with the Bun-global client imports.
  // Startup rejects app keys until the bootstrap slice declares and consumes their registry entries.
  /^packages\/cloud\/src\/start\.ts$/,
  /^packages\/cloud\/src\/_internal\/canvas-worker\.ts$/,
  // Test project with a server of its own; it has no Cloud configuration.
  /^tests\/fixtures\/ui-ssr\//,
  // Evaluation harness invoked by scripts, not application runtime.
  /\.eval\.ts$/,
  /^scripts\//,
  /^apps\/cloud\/docs\//,
];

const envRead = /\b(?:process|Bun)\.env\b/;

/**
 * Configuration enters through the typed env definitions; everything else
 * receives values through those modules. Tests and tooling stay free to read
 * the environment directly.
 */
export const rule: Rule = {
  name: "no-process-env",
  description: "process.env and Bun.env are read only in env definition modules, tooling, and tests",
  run: async ({ workspaceRoot }) => {
    const roots = [...packageIds(workspaceRoot).map((id) => join(workspaceRoot, packageDir(id))), join(workspaceRoot, "tests")];
    const findings: Finding[] = [];

    for (const file of roots.flatMap((root) => listFiles(root, sourceFilePattern)).sort()) {
      const path = relative(workspaceRoot, file);
      if (isTestFile(path) || inPackageFolder(path, "scripts", "test", "bench") || allowed.some((pattern) => pattern.test(path))) continue;
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (envRead.test(line))
            findings.push({ file, line: index + 1, message: "read configuration through the application's env module" });
        });
    }

    return findings;
  },
};
