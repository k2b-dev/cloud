import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoots } from "../workspace";
import { isTestFile, listFiles } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * A `var(--k2b-…)`, `var(--k2-…)` (v2) or `var(--ui-…)` that nothing defines resolves to nothing: a removed token silently turns red text
 * black or drops a background. Every such use without a fallback names a custom property that some stylesheet
 * declares, or that code sets at runtime as a quoted name (a style object key or `setProperty`). Tests are skipped,
 * because they may name removed tokens on purpose.
 */
const ROOTS = [...packageRoots, "apps/cloud/docs", "fixtures", "styles.css"];
const NAME = String.raw`--(?:k2b|k2|ui)-[\w-]*\w`;
const declaration = new RegExp(`(${NAME})\\s*:`, "g");
// A style object key (`"--k2b-lane": value`) or `setProperty("--k2b-lane", …)`; a read such as `getPropertyValue` defines nothing.
const runtime = new RegExp(String.raw`["'\`](${NAME})["'\`]\s*:|setProperty\(\s*["'\`](${NAME})["'\`]`, "g");
const use = new RegExp(`var\\(\\s*(${NAME})\\s*(,?)`, "g");

const lineAt = (source: string, index: number) => source.slice(0, index).split("\n").length;

/**
 * Inputs that come from outside every stylesheet: the page or the platform sets the one colour of an app on the
 * `@k2b/ui/v2` scope. v2.css reads it without a fallback on purpose: without it, the mixes made from it are invalid
 * and their readers fall back to the blue of v2.
 */
const external = new Set(["--k2-app"]);

export const rule: Rule = {
  name: "css-variables",
  description: "Every var(--k2b-*), var(--k2-*) and var(--ui-*) without a fallback names a custom property that is defined",
  run: async ({ workspaceRoot }) => {
    const files = ROOTS.flatMap((root) => {
      const path = join(workspaceRoot, root);
      if (!existsSync(path)) return [];
      return root.endsWith(".css") ? [path] : listFiles(path, /\.(?:css|ts|tsx)$/);
    })
      .filter((file) => !isTestFile(file))
      .sort();
    // Stylesheet comments name tokens without using them; blanking them keeps every line number.
    const sources = files.map((file) => ({
      file,
      source: ((source) =>
        file.endsWith(".css") ? source.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " ")) : source)(
        readFileSync(file, "utf8"),
      ),
    }));

    const defined = new Set<string>();
    for (const { file, source } of sources) {
      for (const match of source.matchAll(declaration)) defined.add(match[1]!);
      if (!file.endsWith(".css")) for (const match of source.matchAll(runtime)) defined.add((match[1] ?? match[2])!);
    }

    const findings: Finding[] = [];
    for (const { file, source } of sources) {
      for (const match of source.matchAll(use)) {
        const name = match[1]!;
        // A fallback makes the property optional; a name built in a template, such as `--k2b-lane-${unit}`, is open.
        if (match[2] === "," || /[-$]/.test(source[(match.index ?? 0) + match[0].indexOf(name) + name.length] ?? "")) continue;
        if (defined.has(name) || external.has(name)) continue;
        findings.push({
          file,
          line: lineAt(source, match.index ?? 0),
          message: `${name} is not defined anywhere, so var(${name}) resolves to nothing. Use the current @k2b/ui token (for example --k2b-danger-text, --k2b-text-muted, --k2b-focus-ring) or add a fallback.`,
        });
      }
    }
    return findings;
  },
};
