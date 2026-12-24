import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { packageDir, packageIds } from "../workspace";
import { listFiles, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

const BASELINE = "scripts/checks/core-font-preloads.baseline";
const BASELINE_HEADER = [
  "# Browser tests and fixtures that build Core's fonts.css without plexPreloads, one file per line.",
  "# Migrations remove entries; the rule never adds lines.",
  "# `bun scripts/check.ts core-font-preloads --fix` removes the files that now use plexPreloads or no Core fonts.",
];

const readBaseline = (path: string): Set<string> =>
  new Set(
    existsSync(path)
      ? readFileSync(path, "utf8")
          .split("\n")
          .filter((line) => line.trim() && !line.startsWith("#"))
      : [],
  );

/** Test files and fixtures that build Core's fonts.css (`buildFontAssets(…)`) but do not preload its faces. */
export const collectCoreFontFindings = (workspaceRoot: string): string[] => {
  const files: string[] = [];
  for (const id of packageIds(workspaceRoot)) {
    for (const dir of ["src", "scripts", "test"]) {
      for (const file of listFiles(join(workspaceRoot, packageDir(id), dir), sourceFilePattern)) {
        // the build scripts serve the faces to real pages, whose head preloads them (packages/cloud font-preloads)
        if (!/(?:\.test|[.-]fixture)\.tsx?$/.test(file)) continue;
        const source = readFileSync(file, "utf8");
        if (/\bbuildFontAssets\(/.test(source) && !/\bplexPreloads\(/.test(source)) files.push(relative(workspaceRoot, file));
      }
    }
  }
  return files.sort();
};

/**
 * Core's fonts.css shows a Plex face only if it is there for the first frame (`font-display: optional`). A browser test
 * or fixture that builds it serves the faces as a Cloud page head preloads them, with `plexPreloads` from
 * packages/ui/test/plex-preloads.ts: else a face that arrives late stays out of the server's page, and WebKit draws
 * text laid out later (an island's first render) with it, so the same page measures two ways (#4612).
 */
export const rule: Rule = {
  name: "core-font-preloads",
  description: "Browser tests that build Core's fonts.css preload its faces with plexPreloads, as a Cloud page does",
  run: async ({ workspaceRoot, fix }) => {
    const baselinePath = join(workspaceRoot, BASELINE);
    const baseline = readBaseline(baselinePath);
    const found = collectCoreFontFindings(workspaceRoot);
    const failures: Finding[] = found
      .filter((file) => !baseline.has(file))
      .map((file) => ({
        file: join(workspaceRoot, file),
        message:
          "builds Core's fonts.css without plexPreloads: put its links in the head and answer fonts.css once the faces are served (packages/ui/test/plex-preloads.ts)",
      }));
    const gone = [...baseline].filter((file) => !found.includes(file));
    if (fix && gone.length > 0) {
      for (const file of gone) baseline.delete(file);
      writeFileSync(baselinePath, `${[...BASELINE_HEADER, ...[...baseline].sort()].join("\n")}\n`);
    } else {
      for (const file of gone)
        failures.push({
          file: baselinePath,
          message: `${file} no longer needs its entry; remove it (bun scripts/check.ts core-font-preloads --fix).`,
        });
    }
    return failures;
  },
};
