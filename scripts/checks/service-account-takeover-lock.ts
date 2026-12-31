import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { listFiles, listPackageFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

const NAME = "objectForTakeover";
const HOME = "packages/cloud/src/services/object-service-account-grants.ts";
/** The one file that may use it. */
export const TAKEOVER = "packages/cloud/src/services/service-account-takeover.ts";
const MODULE = /(?:^|\/)object-service-account-grants(?:\.ts)?$/;

const ADVICE =
  "`objectForTakeover()` counts an object as locked and managed without asking anybody. Only the takeover of old accounts may do that. Use `lock()` in object-service-account-grants.ts, which asks whether the caller manages the object";

const isHome = (node: ts.Node | undefined) => !!node && ts.isStringLiteralLike(node) && MODULE.test(node.text);

/** Whether a node hands out every name of the file, so that the function could be used under another one. */
const takesWholeFile = (node: ts.Node): boolean => {
  if (ts.isImportDeclaration(node))
    return isHome(node.moduleSpecifier) && !!node.importClause?.namedBindings && ts.isNamespaceImport(node.importClause.namedBindings);
  if (ts.isExportDeclaration(node)) return isHome(node.moduleSpecifier) && !(node.exportClause && ts.isNamedExports(node.exportClause));
  if (ts.isExternalModuleReference(node)) return isHome(node.expression);
  if (!ts.isCallExpression(node) || !isHome(node.arguments[0])) return false;
  return node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require");
};

/** The takeover imports the function under its own name and calls it. Anything else would pass it on. */
const isUseOfTakeover = (node: ts.Node) =>
  (ts.isImportSpecifier(node.parent) && !node.parent.propertyName) || (ts.isCallExpression(node.parent) && node.parent.expression === node);

export const takeoverLockUses = (file: string, source: string): Finding[] => {
  const { sourceFile, findings } = parseSource(file, source);
  const visit = (node: ts.Node): void => {
    const named = (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === NAME;
    if ((named && !(file === TAKEOVER && isUseOfTakeover(node))) || takesWholeFile(node))
      findings.push({ file, line: sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1, message: ADVICE });
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
};

export const rule: Rule = {
  name: "service-account-takeover-lock",
  description: "Only the takeover of old service accounts treats an object as locked and managed without asking",
  run: async ({ workspaceRoot }) =>
    [...listPackageFiles(workspaceRoot, sourceFilePattern), ...listFiles(join(workspaceRoot, "tests"), sourceFilePattern)].flatMap(
      (path) => {
        const file = relative(workspaceRoot, path);
        const source = readFileSync(path, "utf8");
        if (file === HOME || !(source.includes(NAME) || source.includes("object-service-account-grants"))) return [];
        return takeoverLockUses(file, source);
      },
    ),
};
