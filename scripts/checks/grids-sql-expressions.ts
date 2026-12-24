import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { listFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

/** Schema-sized operators go through the balanced compiler, including conditional separators and prefixed fragments. */
export function checkGridsSqlExpressions(file: string, source: string): Finding[] {
  const { sourceFile, findings } = parseSource(file, source);
  const contains = (node: ts.Node, match: (text: string) => boolean): boolean => {
    if (
      (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) &&
      match(node.text)
    )
      return true;
    return ts.forEachChild(node, (child) => contains(child, match) || undefined) === true;
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "join") {
      const separator = node.arguments[0];
      const operator = separator && contains(separator, (text) => /^\s*(?:AND|OR|\+)\s*$/.test(text));
      const prefixed =
        separator &&
        ts.isStringLiteralLike(separator) &&
        !separator.text.trim() &&
        contains(node.expression.expression, (text) => /^\s*(?:AND|OR|\+)(?:\s|$)/.test(text));
      if (operator || prefixed) {
        let statement: ts.Node = node;
        while (statement.parent && !ts.isStatement(statement)) statement = statement.parent;
        const comments = source.slice(statement.getFullStart(), statement.getStart(sourceFile));
        if (!/\/\/ sql-chain-bounded: \S[^\n]+/.test(comments))
          findings.push({
            file,
            line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
            message:
              "Use allSql/either/sumSql for SQL operator chains; a bounded arithmetic join needs a sql-chain-bounded comment with its enforced limit.",
          });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
}

export const rule: Rule = {
  name: "grids-sql-expressions",
  description: "Grids SQL operator chains use the balanced compiler or document their enforced bound",
  run: async ({ workspaceRoot }) =>
    listFiles(join(workspaceRoot, "apps/cloud/services/grids/src/engine"), /\.ts$/)
      .filter((file) => !/\.(?:test|suite|test-fixture)\.ts$/.test(file))
      .flatMap((file) => checkGridsSqlExpressions(file, readFileSync(file, "utf8"))),
};
