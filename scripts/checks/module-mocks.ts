import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import ts from "@typescript/typescript6";
import { discoverTestSuites } from "../run-tests";
import { listFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/** Existing child-suite convention: only the CHILD=1 branch may replace modules. */
const inChildBranch = (node: ts.Node, source: ts.SourceFile): boolean => {
  for (let branch = node; branch.parent; branch = branch.parent) {
    const parent = branch.parent;
    if (!ts.isIfStatement(parent) || !ts.isBinaryExpression(parent.expression)) continue;
    const condition = parent.expression;
    if (
      !/^process\.env\.[A-Z0-9_]+_CHILD$/.test(condition.left.getText(source)) ||
      !ts.isStringLiteral(condition.right) ||
      condition.right.text !== "1"
    )
      continue;
    if (condition.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && parent.thenStatement === branch) return true;
    if (condition.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken && parent.elseStatement === branch) return true;
  }
  return false;
};

export const sharedModuleMocks = (file: string, source: string): number[] => {
  if (!/\bmock\s*\.\s*module\s*\(/.test(source)) return [];
  const { sourceFile } = parseSource(file, source);
  const positions: number[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.expression.getText(sourceFile) === "mock" &&
      node.expression.name.text === "module" &&
      !inChildBranch(node, sourceFile)
    )
      positions.push(node.getStart(sourceFile));
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return positions;
};

/** A restored import-time spy still leaves its replacement captured by the imported module. */
export const importTimeSpy = (source: string): number => {
  for (const spy of source.matchAll(/^(?:const|let) ([\w$]+) = spyOn\(/gm)) {
    const tail = source.slice(spy.index);
    const restore = tail.indexOf(`\n${spy[1]}.mockRestore()`);
    if (restore !== -1 && /\bawait import\(/.test(tail.slice(0, restore))) return spy.index;
  }
  return -1;
};
const testFile = /\.(?:test|spec)\.tsx?$/;
const behaviorTest = /\.behavior\.test\.tsx?$/;

const packageTestScript = (cwd: string): string =>
  (JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as { scripts?: Record<string, string> }).scripts?.test ?? "";

/**
 * `mock.module` replaces a module for the whole process. Without `--isolate`,
 * `bun test` runs every file of a suite in one process in directory order, so
 * a module mock (including one in a helper) leaks into files loaded after it and failures
 * depend on the machine's file-system order. Import-time spies have the same
 * problem in both directions: an earlier import bypasses the spy, and a later
 * import reuses the module that captured the spy before it was restored.
 * The rule reads each package's own test script, so a runner that loads an
 * isolated package's files together, like the Grids certification, must pass
 * `--isolate` as well.
 */
export const rule: Rule = {
  name: "module-mocks",
  description: "module mocks and import-time spies run only in test suites that isolate their files",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    const sources = new Map<string, string>();
    const readSource = (file: string): string => {
      let source = sources.get(file);
      if (source === undefined) {
        source = readFileSync(file, "utf8");
        sources.set(file, source);
      }
      return source;
    };
    const imports = new Map<string, string[]>();
    const dependencies = (file: string): string[] => {
      const cached = imports.get(file);
      if (cached) return cached;
      const files = ts.preProcessFile(readSource(file), true).importedFiles.flatMap(({ fileName }) => {
        if (!fileName.startsWith(".")) return [];
        const path = resolve(dirname(file), fileName.replace(/\.jsx?$/, ""));
        const resolved = [path, `${path}.ts`, `${path}.tsx`, join(path, "index.ts"), join(path, "index.tsx")].find(
          (candidate) => sourceFilePattern.test(candidate) && existsSync(candidate),
        );
        return resolved ? [resolved] : [];
      });
      imports.set(file, files);
      return files;
    };
    const reported = new Set<string>();
    for (const suite of await discoverTestSuites(workspaceRoot)) {
      const script = suite.command[1] === "run" ? packageTestScript(suite.cwd) : "";
      if (suite.command.includes("--isolate") || script.includes("--isolate")) continue;
      // Follow actual imports: a standalone child fixture or an isolated DOM
      // helper is not part of this shared suite merely because it lives nearby.
      const pending = listFiles(suite.cwd, testFile).filter((path) => !behaviorTest.test(path));
      const seen = new Set<string>();
      while (pending.length) {
        const file = pending.pop();
        if (!file || seen.has(file)) continue;
        seen.add(file);
        pending.push(...dependencies(file));
        const source = readSource(file);
        const moduleMock = sharedModuleMocks(file, source)[0];
        const index = moduleMock ?? (testFile.test(file) ? importTimeSpy(source) : -1);
        if (index === -1 || reported.has(file)) continue;
        reported.add(file);
        findings.push({
          file,
          line: source.slice(0, index).split("\n").length,
          message: `\`${suite.name}\` shares one process across its test files, so this module replacement depends on file import order; add \`--isolate\` to the package test script or run the mock in a child process like packages/notebooks/src/ws-lifecycle.test.ts`,
        });
      }
    }
    return findings;
  },
};
