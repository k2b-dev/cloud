import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { workspacePackages } from "../workspace";
import { isTestFile, listFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * A menu entry of `@k2b/ui/v2` draws a string in `keys` as it stands, for words such as "F2" or "Entf". A combination
 * written as a string therefore reads "shift+mod+enter" on the screen; `menuKeys("shift+mod+enter")` draws the keycaps
 * of the reader's keyboard. The rule reads objects with a `label` and `keys` in files that name `@k2b/ui/v2`; entries
 * built in other files are not seen.
 */
const combination = /^(?:mod|cmd|meta|ctrl|alt|shift)\+/i;

const property = (object: ts.ObjectLiteralExpression, name: string) =>
  object.properties.find((entry) => entry.name && ts.isIdentifier(entry.name) && entry.name.text === name);

export const rule: Rule = {
  name: "v2-menu-keys",
  description: "A key combination in a v2 menu entry goes through menuKeys(), never as plain text",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const pkg of workspacePackages(workspaceRoot)) {
      for (const file of listFiles(join(workspaceRoot, pkg, "src"), sourceFilePattern)) {
        if (isTestFile(file)) continue;
        const source = readFileSync(file, "utf8");
        if (!source.includes("@k2b/ui/v2") || !source.includes("keys:")) continue;
        const { sourceFile, findings: unreadable } = parseSource(file, source);
        findings.push(...unreadable);
        const visit = (node: ts.Node) => {
          if (ts.isObjectLiteralExpression(node) && property(node, "label")) {
            const keys = property(node, "keys");
            const value = keys && ts.isPropertyAssignment(keys) ? keys.initializer : undefined;
            if (value && ts.isStringLiteralLike(value) && combination.test(value.text))
              findings.push({
                file,
                line: sourceFile.getLineAndCharacterOfPosition(value.getStart(sourceFile)).line + 1,
                message: `keys: "${value.text}" stands on the screen as written; use menuKeys("${value.text}")`,
              });
          }
          ts.forEachChild(node, visit);
        };
        visit(sourceFile);
      }
    }
    return findings;
  },
};
