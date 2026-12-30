import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { workspacePackages } from "../workspace";
import { isTestFile, listFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * A `Table` of `@k2b/ui/v2` sets the name of a row in its own weight (500), in columns and on the phone, so every table
 * reads the same. Strong text (600) around the name makes one table heavier than the others. The rule reads the first
 * column of a list of columns (objects with `title` and `cell`) and what `phone` returns, in files that name
 * `@k2b/ui/v2`; cells written in other files or as functions of their own are not seen.
 */
const property = (object: ts.ObjectLiteralExpression, name: string) =>
  object.properties.find((entry) => entry.name && ts.isIdentifier(entry.name) && entry.name.text === name);

/** The strong texts in here: `<strong>`, `<b>` and `weight="strong"`. */
const strongTexts = (root: ts.Node): ts.Node[] => {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningLikeElement(node)) {
      const heavy = node.attributes.properties.some(
        (attribute) =>
          ts.isJsxAttribute(attribute) &&
          attribute.name.getText() === "weight" &&
          attribute.initializer &&
          ts.isStringLiteral(attribute.initializer) &&
          attribute.initializer.text === "strong",
      );
      if (heavy || ["strong", "b"].includes(node.tagName.getText())) found.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
};

export const rule: Rule = {
  name: "v2-table-names",
  description: "The name of a row in a v2 Table keeps the table's weight, without strong text around it",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const pkg of workspacePackages(workspaceRoot)) {
      for (const file of listFiles(join(workspaceRoot, pkg, "src"), sourceFilePattern)) {
        if (isTestFile(file)) continue;
        const source = readFileSync(file, "utf8");
        if (!source.includes("@k2b/ui/v2") || !source.includes("cell")) continue;
        const { sourceFile, findings: unreadable } = parseSource(file, source);
        findings.push(...unreadable);
        const report = (place: ts.Node) => {
          for (const node of strongTexts(place))
            findings.push({
              file,
              line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
              message: "the table sets the name of a row in its own weight; take the strong text away",
            });
        };
        const visit = (node: ts.Node) => {
          if (ts.isArrayLiteralExpression(node)) {
            const first = node.elements.find(ts.isObjectLiteralExpression);
            const cell = first && property(first, "title") && property(first, "cell");
            if (cell) report(cell);
          }
          if (ts.isJsxAttribute(node) && node.name.getText() === "phone") report(node);
          ts.forEachChild(node, visit);
        };
        visit(sourceFile);
      }
    }
    return findings;
  },
};
