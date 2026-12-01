import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { isDirectory, isTestFile, listFiles } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * A v2 screen takes its text areas and choice menus from `@k2b/ui/v2` (`Input multiline`, `Select`), never a raw
 * `<textarea>` or `<select>`. The v2 controls carry their values in the server's first picture: a textarea's text as
 * its content (a raw textarea's `value` stands there as an attribute, which browsers ignore, so the field is empty
 * until the page comes alive) and the chosen option shown; and they keep the shared look.
 *
 * A v2 screen is an application's frontend `.tsx` file that imports `@k2b/ui/v2` (also a type) or lives in a `v2/`
 * folder. `packages/ui` itself, tests, browser harnesses and fixtures are left out.
 */
const V2_IMPORT = /from\s+["']@k2b\/ui\/v2(?:\/[^"']*)?["']/;
const RAW_CONTROL = /<(textarea|select)\b/g;
const SKIP = /\.(?:test|spec)\.tsx$|harness|fixture/;

/** Every raw `<textarea>` or `<select>` in a source, with its line. */
export const rawFormControls = (source: string): { line: number; tag: string }[] =>
  source.split("\n").flatMap((text, index) => [...text.matchAll(RAW_CONTROL)].map((match) => ({ line: index + 1, tag: match[1]! })));

const isV2Screen = (path: string, source: string) => /\/v2\//.test(path) || V2_IMPORT.test(source);

export const rule: Rule = {
  name: "v2-native-form-controls",
  description: "v2 screens take text areas and choice menus from @k2b/ui/v2, never a raw <textarea> or <select>",
  run: async ({ workspaceRoot }) => {
    const packages = join(workspaceRoot, "packages");
    if (!isDirectory(packages)) return [];
    const findings: Finding[] = [];
    for (const name of readdirSync(packages)) {
      if (name === "ui") continue;
      const src = join(packages, name, "src");
      if (!isDirectory(src)) continue;
      for (const path of listFiles(src, /\.tsx$/)) {
        if (isTestFile(path) || SKIP.test(path)) continue;
        const source = readFileSync(path, "utf8");
        if (!isV2Screen(path, source)) continue;
        for (const { line, tag } of rawFormControls(source))
          findings.push({
            file: relative(workspaceRoot, path),
            line,
            message: `raw <${tag}> in a v2 screen; use ${tag === "textarea" ? "Input multiline" : "Select"} from @k2b/ui/v2, which carries its value in the server's first picture`,
          });
      }
    }
    return findings;
  },
};
