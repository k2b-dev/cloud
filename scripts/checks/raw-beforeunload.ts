import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { workspacePackages } from "../workspace";
import { listFiles, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

const BASELINE = "scripts/checks/raw-beforeunload.baseline";
const BASELINE_HEADER = [
  "# Source files that still guard unsaved input with a raw beforeunload listener, one file per line.",
  "# Moving a file to protectUnsavedInput from @k2b/ssr/nav removes its entry; the rule never adds lines.",
  "# `bun scripts/check.ts raw-beforeunload --fix` removes the files that no longer listen to beforeunload.",
];
/** The one place that may listen: the leave guard that also asks before a page swap. */
const OWNER = "packages/ssr/src/nav-unsaved.ts";
const rawListener = /addEventListener\(\s*["']beforeunload["']|\.onbeforeunload\s*=/;

const readBaseline = (path: string): Set<string> =>
  new Set(
    existsSync(path)
      ? readFileSync(path, "utf8")
          .split("\n")
          .filter((line) => line.trim() && !line.startsWith("#"))
      : [],
  );

/** Shipped source files (not tests) of every workspace that listen to `beforeunload` themselves. */
export const collectRawBeforeUnload = (workspaceRoot: string): string[] => {
  const files: string[] = [];
  for (const dir of workspacePackages(workspaceRoot)) {
    for (const file of listFiles(join(workspaceRoot, dir), sourceFilePattern)) {
      const path = relative(workspaceRoot, file);
      if (path === OWNER || /\/(node_modules|dist|test)\//.test(path) || /\.(test|browser-fixture|browser-harness)\.tsx?$/.test(path))
        continue;
      if (rawListener.test(readFileSync(file, "utf8"))) files.push(path);
    }
  }
  return files.sort();
};

/**
 * A soft navigation (a page swap from @k2b/ssr/nav) never fires `beforeunload`, so input guarded only by it is lost
 * without a question on every page that swaps (#4762, #4765). Unsaved input is protected with `protectUnsavedInput`,
 * which asks before a swap and lets the browser ask before a document load.
 */
export const rule: Rule = {
  name: "raw-beforeunload",
  description: "Unsaved input is protected with protectUnsavedInput from @k2b/ssr/nav, never a raw beforeunload listener",
  run: async ({ workspaceRoot, fix }) => {
    const baselinePath = join(workspaceRoot, BASELINE);
    const baseline = readBaseline(baselinePath);
    const found = collectRawBeforeUnload(workspaceRoot);
    const failures: Finding[] = found
      .filter((file) => !baseline.has(file))
      .map((file) => ({
        file: join(workspaceRoot, file),
        message:
          "listens to beforeunload itself, which a page swap never fires: protect unsaved input with protectUnsavedInput({ dirty, confirm }) from @k2b/ssr/nav",
      }));
    const gone = [...baseline].filter((file) => !found.includes(file));
    if (fix && gone.length > 0) {
      for (const file of gone) baseline.delete(file);
      writeFileSync(baselinePath, `${[...BASELINE_HEADER, ...[...baseline].sort()].join("\n")}\n`);
    } else {
      for (const file of gone)
        failures.push({
          file: baselinePath,
          message: `${file} no longer listens to beforeunload; remove its entry (bun scripts/check.ts raw-beforeunload --fix).`,
        });
    }
    return failures;
  },
};
