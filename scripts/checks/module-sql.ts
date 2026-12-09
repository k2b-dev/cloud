import { readFileSync } from "node:fs";
import ts from "@typescript/typescript6";
import { isTestFile, listFiles, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

const isFunction = (node: ts.Node) =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node) ||
  ts.isConstructorDeclaration(node) ||
  ts.isGetAccessorDeclaration(node) ||
  ts.isSetAccessorDeclaration(node);

/** `sql` tagged templates that run when the module loads, outside any function. */
export const checkSource = (file: string, source: string): Finding[] => {
  if (!source.includes("sql`") && !source.includes("sql<")) return [];
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const findings: Finding[] = [];
  // A script that awaits a query at top level runs it on purpose, after its own start.
  const visit = (node: ts.Node): void => {
    if (isFunction(node) || ts.isAwaitExpression(node)) return;
    if (ts.isTaggedTemplateExpression(node) && ts.isIdentifier(node.tag) && node.tag.text === "sql")
      findings.push({
        file,
        line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
        message:
          "A sql`...` fragment at module level runs on import, before the platform starts its database client, and fails there. Build it inside a function (for example `const fragment = () => sql`...``).",
      });
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
};

export const rule: Rule = {
  name: "module-sql",
  description: "Application and platform modules build SQL only inside functions, never when they load",
  run: async ({ workspaceRoot }) =>
    listFiles(workspaceRoot, sourceFilePattern)
      .filter((file) => /(^|\/)packages\/[^/]+\/src\//.test(file) && !isTestFile(file) && !/\.test-fixture\.tsx?$/.test(file))
      .sort()
      .flatMap((file) => checkSource(file, readFileSync(file, "utf8"))),
};
