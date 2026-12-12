import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { isTestFile, listFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/** File-local guard for menu actions that keep their menu pending while a confirmation is open. */
export function menuConfirmFindings(file: string, source: string): Finding[] {
  if (!source.includes("@k2b/ui/v2")) return [];
  const { sourceFile, findings } = parseSource(file, source);
  const host: ts.CompilerHost = {
    getSourceFile: (name) => (name === file ? sourceFile : undefined),
    getDefaultLibFileName: () => "",
    writeFile: () => {},
    getCurrentDirectory: () => "",
    getDirectories: () => [],
    fileExists: (name) => name === file,
    readFile: (name) => (name === file ? source : undefined),
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  };
  const checker = ts.createProgram([file], { noLib: true, noResolve: true }, host).getTypeChecker();
  const confirms = new Set<ts.Symbol>();
  const dialogs = new Set<ts.Symbol>();
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== "@k2b/ui/v2"
    )
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      const symbol = checker.getSymbolAtLocation(element.name);
      if (!symbol) continue;
      const name = element.propertyName?.text ?? element.name.text;
      if (name === "confirm") confirms.add(symbol);
      if (name === "Dialog") dialogs.add(symbol);
    }
  }
  if (!confirms.size && !dialogs.size) return findings;
  const propertyName = (node: ts.PropertyName | undefined): string | undefined =>
    node && (ts.isIdentifier(node) || ts.isStringLiteral(node)) ? node.text : undefined;
  const localValue = (node: ts.Expression): ts.Expression | ts.FunctionDeclaration | undefined => {
    if (ts.isCallExpression(node)) return localValue(node.expression);
    if (!ts.isIdentifier(node)) return undefined;
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    if (declaration && ts.isVariableDeclaration(declaration)) return declaration.initializer;
    if (declaration && ts.isFunctionDeclaration(declaration)) return declaration;
    return undefined;
  };
  const isConfirm = (node: ts.Expression): boolean => {
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      return symbol !== undefined && confirms.has(symbol);
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === "confirm") {
      const symbol = checker.getSymbolAtLocation(node.expression);
      return symbol !== undefined && dialogs.has(symbol);
    }
    return false;
  };
  // Follow local bindings (including mutation options), without crossing imports or lexical shadows.
  const reachesConfirm = (node: ts.Node, seen = new Set<ts.Node>()): boolean => {
    if (seen.has(node) || ts.isVoidExpression(node)) return false;
    seen.add(node);
    if (ts.isCallExpression(node)) {
      if (isConfirm(node.expression)) return true;
      const local = localValue(node.expression);
      if (local && reachesConfirm(local, seen)) return true;
    }
    return ts.forEachChild(node, (child) => reachesConfirm(child, seen) || undefined) === true;
  };
  const returnsConfirm = (node: ts.Expression, seen = new Set<ts.Node>()): boolean => {
    if (seen.has(node) || ts.isVoidExpression(node)) return false;
    seen.add(node);
    if (ts.isIdentifier(node)) {
      const local = localValue(node);
      if (local && ts.isFunctionDeclaration(local)) return functionReturnsConfirm(local, seen);
      if (local) return returnsConfirm(local, seen);
      return false;
    }
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return functionReturnsConfirm(node, seen);
    if (ts.isConditionalExpression(node)) return returnsConfirm(node.whenTrue, seen) || returnsConfirm(node.whenFalse, seen);
    if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return returnsConfirm(node.right, seen);
      if (node.operatorToken.kind === ts.SyntaxKind.BarBarToken || node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
        return returnsConfirm(node.left, seen) || returnsConfirm(node.right, seen);
    }
    if (ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node)) return returnsConfirm(node.expression, seen);
    if (ts.isCallExpression(node)) {
      if (isConfirm(node.expression)) return true;
      const local = localValue(node.expression);
      if (local && ts.isFunctionDeclaration(local)) return functionReturnsConfirm(local, seen);
      if (local) return returnsConfirm(local, seen);
      if (ts.isPropertyAccessExpression(node.expression) && ["then", "catch", "finally"].includes(node.expression.name.text))
        return returnsConfirm(node.expression.expression, seen) || node.arguments.some((argument) => returnsConfirm(argument, seen));
      if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "mutate") {
        const action = localValue(node.expression.expression);
        return action !== undefined && reachesConfirm(action);
      }
    }
    return false;
  };
  const functionReturnsConfirm = (
    node: ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration,
    seen: Set<ts.Node>,
  ): boolean => {
    if (!node.body) return false;
    if (!ts.isBlock(node.body)) return returnsConfirm(node.body, seen);
    if (node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)) return reachesConfirm(node.body);
    const visitReturn = (child: ts.Node): boolean => {
      if (ts.isFunctionLike(child)) return false;
      if (ts.isReturnStatement(child)) return child.expression !== undefined && returnsConfirm(child.expression, seen);
      return ts.forEachChild(child, (nested) => visitReturn(nested) || undefined) === true;
    };
    return visitReturn(node.body);
  };
  const visit = (node: ts.Node): void => {
    if (
      (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node) || ts.isMethodDeclaration(node)) &&
      propertyName(node.name) === "onClick" &&
      ts.isObjectLiteralExpression(node.parent) &&
      !(ts.isPropertyAssignment(node.parent.parent) && propertyName(node.parent.parent.name) === "action") &&
      node.parent.properties.some((property) => propertyName(property.name) === "label")
    ) {
      const declaration = ts.isShorthandPropertyAssignment(node)
        ? checker.getShorthandAssignmentValueSymbol(node)?.valueDeclaration
        : undefined;
      const unsafe = ts.isPropertyAssignment(node)
        ? returnsConfirm(node.initializer)
        : ts.isMethodDeclaration(node)
          ? functionReturnsConfirm(node, new Set())
          : declaration && ts.isVariableDeclaration(declaration) && declaration.initializer
            ? returnsConfirm(declaration.initializer)
            : declaration && ts.isFunctionDeclaration(declaration)
              ? functionReturnsConfirm(declaration, new Set())
              : false;
      if (unsafe)
        findings.push({
          file,
          line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
          message:
            "A menu action returns a confirmation promise and keeps its menu pending behind the dialog. Launch with () => void action(); keep single-flight, pending and error feedback in the action.",
        });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
}

export const rule: Rule = {
  name: "menu-confirm-promise",
  description: "Menu confirmations close their menu before awaiting the dialog",
  run: async ({ workspaceRoot }) =>
    listFiles(join(workspaceRoot, "packages"), sourceFilePattern)
      .filter((file) => !isTestFile(file))
      .flatMap((file) => menuConfirmFindings(relative(workspaceRoot, file), readFileSync(file, "utf8"))),
};
