import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { listFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";
import { testGraph } from "./test-jsx-graph";

const registrations = new Set([
  "packages/ui/test/ssr-test-plugin.ts",
  "packages/ui/test/solid-dom-preload.ts",
  // It compiles and resolves nothing: Bun tells only a plugin which test file it loads next, and a preload runs once (#6799).
  "packages/ui/test/browser-test-limit.ts",
  // The public app smoke starts this file as its own Bun process with the app's production plugin.
  "packages/cloud/src/_internal/public-surface-ssr.test-fixture.ts",
  // The project's own `dev` command starts its server with this file; no test loads it.
  "tests/fixtures/ui-ssr/src/preload.ts",
]);
/** Files that still register the SSR compiler and write JSX of their own; each one has its issue. */
const ownJsxPending = new Set([
  // #4456
  "apps/cloud/services/chat/src/frontend/ChatPanel.browser-fixture.tsx",
]);
const testFile =
  /\.(?:test|spec)\.tsx?$|(?:fixture|harness|suite|browser-server|ssr-test-plugin)\.tsx?$|(?:^|\/)(?:test|tests)\/|^scripts\/fixtures\//;
const message =
  "Process-wide test plugins must use registerSsrTestPlugin from packages/ui/test/ssr-test-plugin; the DOM compiler belongs only in the runner's solid-dom-preload. Keep other compile modes in Bun.build({ plugins: [...] }).";

/** Strings passed to a subprocess and build-local plugins do not change this test process. */
export const checkSource = (file: string, source: string): Finding[] => {
  // Every finding names a plugin or a preload, and parsing all test files took most of the rule's time.
  if (registrations.has(file) || !/\bplugin\b|-preload|registerSsrTestPlugin\(/.test(source)) return [];
  const { sourceFile, findings } = parseSource(file, source);
  const domTest = /\.behavior\.test\.tsx?$|^packages\/ssr\/test\/browser\//.test(file);
  const report = (node: ts.Node) =>
    findings.push({ file, line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1, message });
  const visit = (node: ts.Node): void => {
    if (
      (ts.isPropertyAccessExpression(node) && node.expression.getText(sourceFile) === "Bun" && node.name.text === "plugin") ||
      (ts.isElementAccessExpression(node) &&
        node.expression.getText(sourceFile) === "Bun" &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        node.argumentExpression.text === "plugin")
    ) {
      report(node);
      return;
    }
    if (ts.isVariableDeclaration(node) && node.initializer?.getText(sourceFile) === "Bun" && ts.isObjectBindingPattern(node.name)) {
      for (const element of node.name.elements)
        if ((element.propertyName ?? element.name).getText(sourceFile) === "plugin") report(element);
    }
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const path = node.moduleSpecifier.text;
      if (path === "bun" && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
        for (const element of node.importClause.namedBindings.elements)
          if ((element.propertyName ?? element.name).text === "plugin") report(element);
      }
      if (path.endsWith("/solid-dom-preload") || path.endsWith("/solid-dom-preload.ts")) report(node);
      if (domTest && /\/(?:ssr-test-plugin|solid-ssr-preload)(?:\.ts)?$/.test(path) && !node.importClause?.isTypeOnly) {
        findings.push({
          file,
          line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
          message: "DOM tests use the runner's solid-dom-preload; importing an SSR compiler changes their process-wide compile mode.",
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  // A file that registers the SSR compiler itself is compiled before that registration runs, so its own JSX goes through
  // Bun's runtime, which Solid lacks (`jsxDEV` is not found since Bun 1.4.3). It worked only while an earlier file of
  // the same process had registered the compiler: splitting a suite into parts made it fail (#4404).
  if (/\bregisterSsrTestPlugin\(/.test(source) && !ownJsxPending.has(file)) {
    const jsx = (node: ts.Node): ts.Node | undefined =>
      ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node) ? node : ts.forEachChild(node, jsx);
    const found = jsx(sourceFile);
    if (found)
      findings.push({
        file,
        line: sourceFile.getLineAndCharacterOfPosition(found.getStart(sourceFile)).line + 1,
        message:
          "This file registers the SSR compiler itself, so its own JSX is compiled before that and fails on load when it runs first in its process. Use createComponent here and keep JSX in the modules it imports after registerSsrTestPlugin.",
      });
  }
  return findings;
};

/** A test that loads JSX and gets no compiler fails by itself, or only after a file that happened to register it (#7508). */
const checkImports = (root: string, tests: string[]): Finding[] =>
  testGraph(root, (file) => testFile.test(file))(tests).map(({ test, chain }) => {
    const loads = chain.map((file) => relative(root, file)).join(" -> ");
    return {
      file: test,
      message: `Loads JSX without the SSR compiler: ${loads}. Put the registration where this check counts it: at the top of the file, or in a beforeAll(() => { ... }) at the top of the file for the loads in tests, as a statement of its own that calls registerSsrTestPlugin() from packages/ui/test/ssr-test-plugin, or a helper that registers, directly by its name. Load the module with await import below it. A registration inside a test, an if, a try or a describe does not count, also not for a load right below it. A test that needs only a calculation imports a module without JSX.`,
    };
  });

export const rule: Rule = {
  name: "test-solid-plugins",
  description: "tests share the island-aware SSR compiler and register it before they load JSX",
  run: async ({ workspaceRoot }) => {
    const files = ["packages", "apps", "scripts", "tests"].flatMap((root) => listFiles(join(workspaceRoot, root), /\.tsx?$/));
    const checked = files
      .filter((file) => testFile.test(relative(workspaceRoot, file)))
      .flatMap((file) => checkSource(relative(workspaceRoot, file), readFileSync(file, "utf8")))
      .map((finding) => ({ ...finding, file: join(workspaceRoot, finding.file!) }));
    // The runner gives behavior tests and the DOM tests of @k2b/ssr their compiler or browser setup.
    const loaded = files.filter((file) => {
      const path = relative(workspaceRoot, file);
      return /\.(?:test|spec)\.tsx?$/.test(path) && !/\.behavior\.test\.tsx?$/.test(path);
    });
    return [...checked, ...checkImports(workspaceRoot, loaded)];
  },
};
