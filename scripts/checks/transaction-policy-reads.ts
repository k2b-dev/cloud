import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { workspacePackages } from "../workspace";
import { listFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/** Local transaction scopes only: no call-graph inference or guesses about arbitrary policy helpers. */
export const checkTransactionPolicyReads = (file: string, source: string): Finding[] => {
  const { sourceFile, findings } = parseSource(file, source);
  if (findings.length) return findings;
  const policy = new Set<string>();
  const bounded = new Set<string>();
  const pools = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const path = statement.moduleSpecifier.text;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const binding of bindings.elements) {
      const imported = (binding.propertyName ?? binding.name).text;
      const name = binding.name.text;
      if (imported === "sharedWorkstationIdleSeconds" && path.endsWith("/shared-workstation")) policy.add(name);
      if (imported === "withBoundedTransaction" || imported === "withBoundedTransactionLease") bounded.add(name);
      if (imported === "sql" && (path.endsWith("/runtime/clients") || path === "@k2b/cloud")) pools.add(name);
    }
  }
  const visit = (node: ts.Node, inTransaction: boolean): void => {
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
      // Reset at a closure: it might be stored and called after the transaction.
      const executor = node.parameters.some(
        (parameter) =>
          ts.isIdentifier(parameter.name) &&
          !parameter.questionToken &&
          !parameter.initializer &&
          parameter.type &&
          /^(?:SQL|TransactionSQL|typeof sql)$/.test(parameter.type.getText(sourceFile)),
      );
      const parent = node.parent;
      const call = ts.isCallExpression(parent) ? parent : undefined;
      const callback = Boolean(
        node.parameters.length &&
          call &&
          ((ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "begin") ||
            (ts.isIdentifier(call.expression) && bounded.has(call.expression.text) && call.arguments[2] === node)),
      );
      inTransaction = executor || callback;
    }
    if (inTransaction && ts.isCallExpression(node)) {
      const callee = node.expression;
      const source = node.arguments[0];
      const global = (value: ts.Node) => ts.isIdentifier(value) && (pools.has(value.text) || value.text === "undefined");
      const unsafe =
        ts.isIdentifier(callee) &&
        policy.has(callee.text) &&
        (!source ||
          global(source) ||
          (ts.isObjectLiteralExpression(source) &&
            source.properties.some(
              (property) =>
                ts.isPropertyAssignment(property) && property.name.getText(sourceFile) === "cacheMissDb" && global(property.initializer),
            )));
      if (unsafe)
        findings.push({
          file,
          line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
          message: "An idle-policy read inside a transaction must use its executor; preserve cached hits with { cacheMissDb: tx }.",
        });
    }
    ts.forEachChild(node, (child) => visit(child, inTransaction));
  };
  visit(sourceFile, false);
  return findings;
};

export const rule: Rule = {
  name: "transaction-policy-reads",
  description: "Shared-workstation policy reads use the caller's transaction instead of the global pool",
  run: async ({ workspaceRoot }) =>
    workspacePackages(workspaceRoot)
      .flatMap((root) => listFiles(join(workspaceRoot, root, "src"), sourceFilePattern))
      .filter((file) => !/\.test[.-]/.test(file))
      .flatMap((file) => checkTransactionPolicyReads(file, readFileSync(file, "utf8"))),
};
