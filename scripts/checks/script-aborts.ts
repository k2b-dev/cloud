import { readFileSync } from "node:fs";
import { playwrightImport } from "./browser-launch";
import { isTestFile, listFiles, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

// A page loads parts of its code on demand: a pane when it opens, the chunks that code asks for. A test that aborts
// every script to fail one load cuts those too, and on a slower engine one of them is still on its way: its toast or
// its failed state then stands where the test reads (#4635). The test aborts the one chunk it means, by its name.
/** `.route("**\/*.js"` and `.route("**\/*"`: a pattern that takes every script. */
const everyScript = /\.\s*route\s*\(\s*(["'`])\*\*\/\*(?:\.js)?\1\s*,/g;

/** The text of the call's arguments from its opening parenthesis, balanced over brackets. */
const callText = (source: string, opening: number): string => {
  let depth = 0;
  for (let i = opening; i < source.length; i++) {
    const char = source[i];
    if (char === "(" || char === "[" || char === "{") depth++;
    if (char === ")" || char === "]" || char === "}") depth--;
    if (depth === 0) return source.slice(opening, i + 1);
  }
  return source.slice(opening);
};

export const rule: Rule = {
  name: "script-aborts",
  description: "Browser tests abort the one chunk they fail by its name, never every script of the page",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const file of listFiles(workspaceRoot, sourceFilePattern).sort()) {
      if (!isTestFile(file) && !file.endsWith(".browser-suite.ts")) continue;
      const source = readFileSync(file, "utf8");
      if (!playwrightImport.test(source)) continue;
      for (const match of source.matchAll(everyScript)) {
        const opening = source.indexOf("(", match.index);
        const handler = callText(source, opening);
        // A page without a network serves its own document (`fulfill`) and cuts the rest; a route that lets a load
        // through (`continue`) chooses what it fails. Only a route that aborts every load it takes is reported.
        if (!/\.\s*abort\s*\(/.test(handler) || /\.\s*(?:fulfill|continue|fallback)\s*\(/.test(handler)) continue;
        findings.push({
          file,
          line: source.slice(0, match.index).split("\n").length,
          message:
            "abort the one chunk the test fails by its name (`**/ChatDialogsV2-*.js`), not every script: the page loads other parts on demand too, and on a slower engine their failed load stands where the test reads (#4635)",
        });
      }
    }
    return findings;
  },
};
