import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { isTestFile, listFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

const ROOT = "packages/cloud/src";

/** Files whose mutexes need no owner of their own, each with its reason. An entry without such a mutex is reported. */
export const ALLOWED: Record<string, string> = {
  "packages/cloud/src/_internal/sync-budget.ts": "declares none itself; it hands the declaration of its caller to Sync",
  "packages/cloud/src/services/account-lifecycle/scheduler.ts": "only Core runs the account directory sync",
  "packages/cloud/src/shared-text/log.ts": "the id starts with the topic of the application that owns the documents",
};

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node;

/** Lines of `x.mutex(options)` calls whose options, given inline or as a constant of the same file, name no owner. */
export const mutexesWithoutOwner = (file: string, source: string): { lines: number[]; findings: Finding[] } => {
  const { sourceFile, findings } = parseSource(file, source);
  const constants = new Map<string, ts.Expression>();
  const calls: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
      constants.set(node.name.text, unwrap(node.initializer));
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "mutex")
      calls.push(node);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  const named = (argument: ts.Expression | undefined) => {
    if (!argument) return false;
    const direct = unwrap(argument);
    const options = ts.isIdentifier(direct) ? constants.get(direct.text) : direct;
    return (
      !!options &&
      ts.isObjectLiteralExpression(options) &&
      options.properties.some((property) => property.name && ts.isIdentifier(property.name) && property.name.text === "owner")
    );
  };
  const lines = calls
    .filter((call) => !named(call.arguments[0]))
    .map((call) => sourceFile.getLineAndCharacterOfPosition(call.getStart()).line + 1);
  return { lines, findings };
};

export const rule: Rule = {
  name: "shared-mutex-owner",
  description: "A mutex declared in the platform package names its owner, so every application can open it",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    const used = new Set<string>();
    for (const path of listFiles(join(workspaceRoot, ROOT), sourceFilePattern)) {
      const source = readFileSync(path, "utf8");
      if (isTestFile(path) || !source.includes(".mutex(")) continue;
      const file = relative(workspaceRoot, path);
      const result = mutexesWithoutOwner(file, source);
      findings.push(...result.findings);
      if (result.lines.length && ALLOWED[file]) {
        used.add(file);
        continue;
      }
      for (const line of result.lines)
        findings.push({
          file,
          line,
          message:
            'mutex without an owner in shared platform code: Sync gives it to the application that opens it first, and every other application then fails on drift. Set `owner: "cloud"`; an id that already shipped without one needs a new id',
        });
    }
    for (const file of Object.keys(ALLOWED))
      if (!used.has(file))
        findings.push({ file, message: "has no mutex without an owner any more; remove it from ALLOWED in shared-mutex-owner.ts" });
    return findings;
  },
};
