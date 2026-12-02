import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { isTestFile, listFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

// A test file that downloads while it loads makes every run of it depend on that host: datev-xml.test.ts fetched
// DATEV's archives at its top level, and a slow developer.datev.de failed unrelated unit shards with a TimeoutError
// no test owned (#4562). A test reads a cache that a dedicated job or script fills, and skips with its reason while
// that cache is empty.
const fetchCall = /(?<![.\w$])(?:(?:Bun|globalThis|self)\.)?fetch\s*\(/;
const directFetch = new Set(["fetch", "Bun.fetch", "globalThis.fetch", "self.fetch"]);
/** The integration gate probes only the CLOUD_TEST_* targets a run configures, and fails loudly by contract. */
const infrastructureGate = "scripts/fixtures/test-infra.ts";

/** The file a relative import names, as Bun resolves it for these sources. */
const resolveImport = (from: string, specifier: string): string | undefined => {
  const base = join(dirname(from), specifier);
  return [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find(
    (path) => sourceFilePattern.test(path) && existsSync(path),
  );
};

/** Local names bound by relative imports, mapped to the module they come from. */
const relativeImports = (file: string, sourceFile: ts.SourceFile): Map<string, string> => {
  const names = new Map<string, string>();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const specifier = statement.moduleSpecifier.text;
    const clause = statement.importClause;
    if (!specifier.startsWith(".") || !clause || clause.isTypeOnly) continue;
    const module = resolveImport(file, specifier);
    if (!module) continue;
    if (clause.name) names.set(clause.name.text, module);
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) names.set(bindings.name.text, module);
    if (bindings && ts.isNamedImports(bindings)) for (const element of bindings.elements) names.set(element.name.text, module);
  }
  return names;
};

/** Every expression awaited while the module loads: outside functions and class bodies. */
const importTimeAwaits = (sourceFile: ts.SourceFile): ts.AwaitExpression[] => {
  const found: ts.AwaitExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (ts.isAwaitExpression(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  for (const statement of sourceFile.statements) visit(statement);
  return found;
};

export const rule: Rule = {
  name: "import-time-downloads",
  description: "test files never download while they load; they read a cache and skip with a reason when it is empty",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    const fetches = new Map<string, boolean>();
    const callsFetch = (module: string) => {
      const known = fetches.get(module) ?? fetchCall.test(readFileSync(module, "utf8"));
      fetches.set(module, known);
      return known;
    };
    for (const file of listFiles(workspaceRoot, sourceFilePattern).sort()) {
      if (!isTestFile(file)) continue;
      const source = readFileSync(file, "utf8");
      if (!source.includes("await")) continue;
      const parsed = parseSource(file, source);
      findings.push(...parsed.findings);
      const imports = relativeImports(file, parsed.sourceFile);
      for (const awaited of importTimeAwaits(parsed.sourceFile)) {
        const call = awaited.expression;
        if (!ts.isCallExpression(call)) continue;
        const callee = call.expression.getText(parsed.sourceFile);
        const owner = imports.get(callee.split(".")[0] ?? "");
        const line = parsed.sourceFile.getLineAndCharacterOfPosition(awaited.getStart(parsed.sourceFile)).line + 1;
        if (directFetch.has(callee))
          findings.push({
            file,
            line,
            message: "the test downloads while it loads; read a cache a dedicated job fills, and skip with a reason while it is empty",
          });
        else if (owner && relative(workspaceRoot, owner) !== infrastructureGate && callsFetch(owner))
          findings.push({
            file,
            line,
            message: `${callee}() comes from ${relative(dirname(file), owner)}, which calls fetch(): the test may download while it loads. Read a cache from a module that never fetches, fill it in a dedicated job, and skip with a reason while it is empty`,
          });
      }
    }
    return findings;
  },
};
