import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { workspacePackages } from "../workspace";
import { isTestFile, listFiles, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/** The former island props format: the wrapper's `data-props` attribute, read as markup or through `dataset`. */
// No word boundary before `data-props`: a regular expression in the source writes it as `\bdata-props`.
const formerFormat = /data-props\b|\bdataset\.props\b|\bdataset\[\s*["']props["']\s*\]/;

/** `@k2b/ssr` owns the props format and tests it itself; this rule, the helper and their tests name the former format on purpose. */
const allowed = (path: string) =>
  path.startsWith("packages/ssr/") ||
  ["scripts/checks/island-props-reads.ts", "scripts/checks/island-props-reads.test.ts", "scripts/fixtures/island-props.test.ts"].includes(
    path,
  );

/** Tests, their fixtures and harnesses, and scripts: the code that reads island props out of rendered HTML. */
const testCode = (path: string) =>
  isTestFile(path) || /(?:fixture|harness)[^/]*\.tsx?$/.test(path) || /(?:^|\/)(?:scripts|tests|fixtures)\//.test(path);

/**
 * Since #4510 `@k2b/ssr` writes island props into the comment `<!--ssr-props:…-->`, the wrapper's first child. Test
 * code that still looks for `data-props` finds nothing, and a payload budget on it passes on 0 bytes (#4649).
 * `islandProps()` from `scripts/fixtures/island-props.ts` reads the props as `mount()` does and fails on 0 bytes.
 */
export const rule: Rule = {
  name: "island-props-reads",
  description: "Test code reads island props through scripts/fixtures/island-props.ts, never the former data-props attribute",
  run: async ({ workspaceRoot }) => {
    const roots = [...workspacePackages(workspaceRoot), "tests", "scripts", "fixtures"].map((path) => join(workspaceRoot, path));
    const findings: Finding[] = [];
    for (const file of [...new Set(roots.flatMap((root) => listFiles(root, sourceFilePattern)))].sort()) {
      const path = relative(workspaceRoot, file).split(sep).join("/");
      if (allowed(path) || !testCode(path)) continue;
      const source = readFileSync(file, "utf8");
      if (!formerFormat.test(source)) continue;
      source.split("\n").forEach((text, index) => {
        if (!formerFormat.test(text)) return;
        findings.push({
          file,
          line: index + 1,
          message:
            "@k2b/ssr writes island props into the <!--ssr-props:…--> comment, not data-props; read them with islandProps() from scripts/fixtures/island-props.ts, which fails on 0 bytes",
        });
      });
    }
    return findings;
  },
};
