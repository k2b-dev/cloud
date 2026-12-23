import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { workspacePackages } from "../workspace";
import { isTestFile, listFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

function field(node: ts.ObjectLiteralExpression, name: string) {
  return node.properties.find((p) => p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name);
}

function literal(node: ts.Expression): ts.Expression {
  if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node) || ts.isSatisfiesExpression(node)) return literal(node.expression);
  return node;
}

// A submenu is one action here. Its own array is checked when the visitor reaches it.
function actions(array: ts.ArrayLiteralExpression): number {
  let count = 0;
  for (const element of array.elements) {
    const item = literal(element);
    if (ts.isSpreadElement(item)) {
      const spread = literal(item.expression);
      if (ts.isArrayLiteralExpression(spread)) count += actions(spread);
      continue;
    }
    if (!ts.isObjectLiteralExpression(item) || field(item, "choice") || field(item, "checked")) continue;
    if (field(item, "label")) {
      count++;
      continue;
    }
    const items = field(item, "items");
    if (!items || !ts.isPropertyAssignment(items)) continue;
    const heading = field(item, "title") ?? field(item, "sectionLabel");
    if (heading && (!ts.isPropertyAssignment(heading) || !ts.isStringLiteralLike(heading.initializer) || heading.initializer.text.trim()))
      return Number.NaN;
    const children = literal(items.initializer);
    if (ts.isArrayLiteralExpression(children)) count += actions(children);
  }
  return count;
}

function isMenu(array: ts.ArrayLiteralExpression) {
  for (let parent: ts.Node | undefined = array.parent; parent; parent = parent.parent) {
    if (ts.isJsxAttribute(parent)) {
      const attr = parent.name.getText();
      return /menu/i.test(attr) || (attr === "items" && /Menu|Dropdown/.test(parent.parent.parent.tagName.getText()));
    }
    if (ts.isPropertyAssignment(parent) && /menu/i.test(parent.name.getText())) return true;
    if (
      ts.isVariableDeclaration(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isArrowFunction(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isAsExpression(parent)
    ) {
      if (/Menu(Entry|Item)|Dropdown(Item|Action|Section)/.test(parent.type?.getText() ?? "")) return true;
      if (ts.isVariableDeclaration(parent)) return /menu/i.test(parent.name.getText());
      if (ts.isFunctionDeclaration(parent)) return /menu/i.test(parent.name?.getText() ?? "");
    }
    if (ts.isArrayLiteralExpression(parent) && !ts.isPropertyAssignment(array.parent)) return false;
  }
  return false;
}

export const rule: Rule = {
  name: "menu-groups",
  description: "Group menus of more than seven actions under short headings",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const pkg of workspacePackages(workspaceRoot)) {
      for (const file of listFiles(join(workspaceRoot, pkg, "src"), sourceFilePattern)) {
        if (isTestFile(file)) continue;
        const source = readFileSync(file, "utf8");
        if (!/menu|dropdown/i.test(source) || !source.includes("label")) continue;
        const { sourceFile, findings: unreadable } = parseSource(file, source);
        findings.push(...unreadable);
        const visit = (node: ts.Node) => {
          if (ts.isArrayLiteralExpression(node) && actions(node) > 7 && isMenu(node)) {
            const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
            const nearby = source
              .split("\n")
              .slice(Math.max(0, line - 2), line)
              .join("\n");
            if (!/menu-groups: allow \S/.test(nearby))
              findings.push({ file, line, message: "Group more than seven actions under short titles after the first group (UI-33)." });
          }
          ts.forEachChild(node, visit);
        };
        visit(sourceFile);
      }
    }
    return findings;
  },
};
