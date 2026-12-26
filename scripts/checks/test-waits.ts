import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { packageRoots, siteRoots } from "../workspace";
import { listFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

const BASELINE = "scripts/checks/test-waits.baseline";
// Browser suites hold the test bodies a `.test.ts` file runs for each engine.
const testWaitFiles = /\.(?:test|browser-suite)\.tsx?$/;
const message =
  "Wait for an observable condition with a bounded deadline (poll it, await an event, a log, a hook, or a recorded state), or add // fixed wait: <reason>.";
const cappedMessage =
  "A polling loop with a fixed number of attempts is a hidden wall-clock budget that a loaded runner outlasts (#2204). Await the condition's own signal, or bound it by the test's timeout; or add // fixed wait: <reason>.";
/** `for (let i = 0; i < N && …; i++) await sleep(ms)`: N attempts of ms each decide the outcome, not the condition. */
const cappedPolling =
  /\bfor\s*\(\s*let\s+([A-Za-z_$][\w$]*)\s*=\s*0\s*;\s*\1\s*<\s*\d[\d_]*\s*(?:&&|\|\|)[^;]*;[^)]*\)\s*await\s+(?:Bun\s*\.\s*)?sleep\s*\(/g;

/** Read a call's arguments from code whose comments and strings have been blanked. */
const callArguments = (code: string, opening: number): { end: number; args: string[] } => {
  const args: string[] = [];
  let depth = 1;
  let start = opening + 1;
  for (let i = start; i < code.length; i++) {
    const char = code[i];
    if (char === "(" || char === "[" || char === "{") depth++;
    if (char === ")" || char === "]" || char === "}") depth--;
    if (depth === 0) return { end: i, args: [...args, code.slice(start, i)] };
    if (char === "," && depth === 1) {
      args.push(code.slice(start, i));
      start = i + 1;
    }
  }
  return { end: code.length, args };
};

const fixedDuration = (arg: string | undefined): boolean =>
  arg !== undefined &&
  /^\s*(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.[\d_]*)?(?:[eE][+-]?\d[\d_]*)?)\s*$/.test(arg) &&
  Number(arg.replaceAll("_", "")) >= 1_000;

const isTimerOnlyPromise = (executor: string): boolean => {
  const parameter = /^\s*(?:function(?:\s+[\w$]+)?\s*\(\s*|\(\s*)?([A-Za-z_$][\w$]*)\s*(?=[,)]|=>)/.exec(executor);
  if (!parameter) return false;
  const resolve = parameter[1]!;
  const referencesResolve = new RegExp(`(?<![\\w$])${resolve.replaceAll("$", "\\$")}(?![\\w$])`);
  // Skip the parameter binding; only uses outside timer callbacks disqualify a sleep.
  const body = executor.slice(parameter[0].length);
  let outsideCallbacks = body;
  let timerResolves = false;
  for (const timer of body.matchAll(/\bsetTimeout\s*\(/g)) {
    const opening = timer.index + timer[0].lastIndexOf("(");
    const { args } = callArguments(body, opening);
    if (!fixedDuration(args[1])) continue;
    const callback = args[0] ?? "";
    const functionBody = /^\s*(?:function(?:\s+[\w$]+)?\s*\([^)]*\)|(?:\([^)]*\)|[\w$]+)\s*=>)([\s\S]*)$/.exec(callback)?.[1];
    if (callback.trim() !== resolve && !(functionBody && referencesResolve.test(functionBody))) continue;
    timerResolves = true;
    const start = opening + 1;
    outsideCallbacks = outsideCallbacks.slice(0, start) + " ".repeat(callback.length) + outsideCallbacks.slice(start + callback.length);
  }
  return timerResolves && !referencesResolve.test(outsideCallbacks);
};

/** Blank comments and strings without changing positions or line numbers. */
export const checkTestWaitsSource = (file: string, source: string): Finding[] => {
  const optOuts = new Set<number>();
  const code = source.replace(
    /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
    (token, offset: number) => {
      if (/^\/\/[ \t]*fixed wait:[ \t]*\S/.test(token)) optOuts.add(source.slice(0, offset).split("\n").length);
      return token.replace(/[^\r\n]/g, " ");
    },
  );
  const findings: Finding[] = [];
  for (const match of code.matchAll(/\bawait\s+(?:(?:Bun\s*\.\s*)?sleep\s*\(|new\s+Promise(?:\s*<[^>]*>)?\s*\()/g)) {
    const opening = match.index + match[0].lastIndexOf("(");
    const call = callArguments(code, opening);
    let fixed = fixedDuration(call.args[0]);
    if (/\bnew\s+Promise\b/.test(match[0])) {
      fixed = isTimerOnlyPromise(call.args[0] ?? "");
    }
    const line = code.slice(0, match.index).split("\n").length;
    if (fixed && !optOuts.has(line) && !optOuts.has(line - 1)) findings.push({ file, line, message });
  }
  for (const match of code.matchAll(cappedPolling)) {
    const line = code.slice(0, match.index).split("\n").length;
    if (!optOuts.has(line) && !optOuts.has(line - 1)) findings.push({ file, line, message: cappedMessage });
  }
  return findings;
};

const asyncMessage =
  "This wait takes the promise of an asynchronous condition for a yes and goes on at once, also when it resolves to false. Use waitInPageAsync(page, what, condition, { arg }) from packages/ui/test/browser.ts, or pass a condition that answers without a promise.";
/** The calls that do not await their condition, with the position of the condition among their arguments. */
const waits: ReadonlyMap<string, number> = new Map([
  ["waitForFunction", 0],
  ["waitForURL", 0],
  ["waitInPage", 2],
]);
const waitCall = new RegExp(`\\b(?:${[...waits.keys()].join("|")})\\b`);
const promiseText = /\b(?:async|await)\b|\bnew Promise\b|\bPromise\.\w+\(|\.then\(|\bfetch\(/;

/** A parsed file and its path on disk, from which its relative imports are followed. */
type Source = { sourceFile: ts.SourceFile; path: string };
type Value = { node: ts.Expression | ts.FunctionLikeDeclaration; source: Source };

const unwrap = (value: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(value) ||
  ts.isAsExpression(value) ||
  ts.isNonNullExpression(value) ||
  ts.isSatisfiesExpression(value) ||
  ts.isTypeAssertionExpression(value)
    ? unwrap(value.expression)
    : value;

/** What `name` is declared as among `statements`; `null` for a declaration that names no readable value. */
const declaredIn = (statements: ts.NodeArray<ts.Statement>, name: string) => {
  for (const statement of statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement;
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name)) {
        if (declaration.name.text === name) return declaration.initializer ?? null;
      } else if (declaration.name.elements.some((element) => ts.isBindingElement(element) && element.name.getText() === name)) return null;
    }
  }
  return undefined;
};

/** The value a relative import of `name` names. */
const imported = (source: Source, name: string): Value | undefined => {
  for (const statement of source.sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const from = statement.moduleSpecifier.text;
    const named = statement.importClause?.namedBindings;
    if (!from.startsWith(".") || !named || !ts.isNamedImports(named)) continue;
    const element = named.elements.find((entry) => entry.name.text === name);
    if (!element) continue;
    const path = ["", ".ts", ".tsx", ".js", "/index.ts"]
      .map((ending) => join(dirname(source.path), from) + ending)
      .find((candidate) => /\.[cm]?[jt]sx?$/.test(candidate) && existsSync(candidate));
    if (!path) return undefined;
    const { sourceFile } = parseSource(path, readFileSync(path, "utf8"));
    const node = declaredIn(sourceFile.statements, (element.propertyName ?? element.name).text);
    return node ? { node, source: { sourceFile, path } } : undefined;
  }
  return undefined;
};

/** What a name stands for where it is used: the nearest declaration wins, so a parameter or a local hides a function. */
const declarationOf = (name: ts.Identifier, source: Source): Value | undefined => {
  for (let scope: ts.Node | undefined = name.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some((parameter) => parameter.name.getText() === name.text)) return undefined;
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope) && !ts.isCaseClause(scope) && !ts.isDefaultClause(scope)) continue;
    const node = declaredIn(scope.statements, name.text);
    if (node !== undefined) return node ? { node, source } : undefined;
  }
  return imported(source, name.text);
};

/** The function an expression names or is: written in place, a variable, an import, or a member of an object. */
const functionOf = (
  value: ts.Expression | ts.FunctionLikeDeclaration,
  source: Source,
  seen: Set<ts.Node>,
): { fn: ts.FunctionLikeDeclaration; source: Source } | undefined => {
  if (ts.isFunctionLike(value)) return { fn: value as ts.FunctionLikeDeclaration, source };
  const expression = unwrap(value as ts.Expression);
  if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) return { fn: expression, source };
  if (seen.has(expression)) return undefined;
  seen.add(expression);
  if (ts.isIdentifier(expression)) {
    const declared = declarationOf(expression, source);
    return declared && functionOf(declared.node, declared.source, seen);
  }
  if (!ts.isPropertyAccessExpression(expression) || !ts.isIdentifier(expression.expression)) return undefined;
  const object = declarationOf(expression.expression, source);
  if (!object || ts.isFunctionLike(object.node)) return undefined;
  const literal = unwrap(object.node as ts.Expression);
  if (!ts.isObjectLiteralExpression(literal)) return undefined;
  const member = literal.properties.find((property) => property.name?.getText() === expression.name.text);
  if (!member) return undefined;
  if (ts.isMethodDeclaration(member)) return { fn: member, source: object.source };
  if (ts.isPropertyAssignment(member)) return functionOf(member.initializer, object.source, seen);
  return ts.isShorthandPropertyAssignment(member) ? functionOf(member.name, object.source, seen) : undefined;
};

/** Calls and properties of the browser that are promises. A syntax check has no types, so they are named here. */
const promiseCalls =
  /^(?:fetch|createImageBitmap|caches\.\w+|cookieStore\.(?:get|getAll|set|delete)|indexedDB\.databases|crypto\.subtle\.\w+|customElements\.whenDefined|navigator\.(?:clipboard\.\w+|locks\.(?:query|request)|permissions\.query|serviceWorker\.(?:getRegistration|getRegistrations|register)|storage\.\w+))$/;
const promiseProperties = /^(?:document\.fonts\.ready|navigator\.serviceWorker\.ready)$/;
const browserName = (value: ts.Expression) =>
  value
    .getText()
    .replaceAll(/\s|\?(?=\.)/g, "")
    .replace(/^(?:window|globalThis|self)\./, "");

/** Whether calling `fn` gives a promise: it is `async`, or one of its results is one. */
const returnsPromise = (fn: ts.FunctionLikeDeclaration, source: Source, seen: Set<ts.Node>): boolean => {
  if (seen.has(fn)) return false;
  seen.add(fn);
  if (fn.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)) return true;
  if (!fn.body) return false;
  if (!ts.isBlock(fn.body)) return isPromise(fn.body, source, seen);
  const returned = (node: ts.Node): boolean => {
    if (ts.isFunctionLike(node)) return false;
    if (ts.isReturnStatement(node)) return node.expression !== undefined && isPromise(node.expression, source, seen);
    return ts.forEachChild(node, returned) ?? false;
  };
  return ts.forEachChild(fn.body, returned) ?? false;
};

/** The operators whose result can be one of their sides; a comparison or a sum of a promise is none. */
const passing = new Set([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken]);

const isPromise = (expression: ts.Expression, source: Source, seen: Set<ts.Node>): boolean => {
  const value = unwrap(expression);
  const is = (other: ts.Expression) => isPromise(other, source, seen);
  if (ts.isConditionalExpression(value)) return is(value.whenTrue) || is(value.whenFalse);
  if (ts.isBinaryExpression(value)) {
    if (value.operatorToken.kind === ts.SyntaxKind.CommaToken) return is(value.right);
    return passing.has(value.operatorToken.kind) && (is(value.right) || is(value.left));
  }
  if (ts.isNewExpression(value)) return value.expression.getText() === "Promise";
  if (ts.isPropertyAccessExpression(value)) return promiseProperties.test(browserName(value));
  if (ts.isIdentifier(value)) {
    const declared = declarationOf(value, source);
    if (!declared || ts.isFunctionLike(declared.node) || seen.has(declared.node)) return false;
    seen.add(declared.node);
    return isPromise(declared.node as ts.Expression, declared.source, seen);
  }
  if (!ts.isCallExpression(value)) return false;
  const callee = unwrap(value.expression);
  if (callee.kind === ts.SyntaxKind.ImportKeyword) return true;
  if (
    ts.isPropertyAccessExpression(callee) &&
    (callee.expression.getText() === "Promise" || /^(?:then|catch|finally)$/.test(callee.name.text))
  )
    return true;
  const called = functionOf(callee, source, new Set());
  if (called) return returnsPromise(called.fn, called.source, seen);
  return promiseCalls.test(browserName(callee));
};

/** Asynchronous conditions in waits that do not await them. There is no baseline and no opt-out for these. */
export const checkAsyncConditions = (file: string, source: string, path = file): Finding[] => {
  if (!waitCall.test(source)) return [];
  const { sourceFile, findings } = parseSource(file, source);
  const here: Source = { sourceFile, path };
  const asynchronous = (condition: ts.Expression): boolean => {
    const written = unwrap(condition);
    if (ts.isStringLiteralLike(written) || ts.isTemplateExpression(written)) return promiseText.test(written.getText());
    const named = functionOf(written, here, new Set());
    return named !== undefined && returnsPromise(named.fn, named.source, new Set());
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : "";
      const position = waits.get(name);
      const condition = position === undefined ? undefined : node.arguments[position];
      if (condition && asynchronous(condition))
        findings.push({ file, line: sourceFile.getLineAndCharacterOfPosition(condition.getStart()).line + 1, message: asyncMessage });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
};

const roots = [...packageRoots, ...siteRoots, "apps/cloud/docs/src", "scripts", "tests"];

export const collectTestWaitsFindings = (workspaceRoot: string): Finding[] =>
  roots
    .flatMap((root) => listFiles(join(workspaceRoot, root), testWaitFiles))
    .sort()
    .flatMap((file) => checkTestWaitsSource(relative(workspaceRoot, file), readFileSync(file, "utf8")));

/** Every source file, because helpers for tests and the steps of `verify-cloud` wait too. */
export const collectAsyncConditionFindings = (workspaceRoot: string): Finding[] =>
  [...roots, "skills/verify-cloud"]
    .flatMap((root) => listFiles(join(workspaceRoot, root), /\.(?:[cm]?[jt]sx?)$/))
    .sort()
    .flatMap((file) => checkAsyncConditions(relative(workspaceRoot, file), readFileSync(file, "utf8"), file));

const BASELINE_HEADER = [
  "# Known test-waits findings, one per file: <file> | <count>.",
  "# Migrations lower counts and remove entries; the rule never raises counts or adds lines.",
  "# `bun scripts/check.ts test-waits --fix` lowers counts whose findings are gone.",
];
export const formatBaseline = (counts: ReadonlyMap<string, number>): string =>
  `${[...BASELINE_HEADER, ...[...counts].map(([file, count]) => `${file} | ${count}`).sort()].join("\n")}\n`;

const readBaseline = (path: string): Map<string, number> => {
  const counts = new Map<string, number>();
  if (!existsSync(path)) return counts;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const match = /^(.+) \| ([1-9]\d*)$/.exec(line);
    if (!match) throw new Error(`Invalid test-waits baseline entry: ${line}`);
    counts.set(match[1]!, Number(match[2]));
  }
  return counts;
};

export const rule: Rule = {
  name: "test-waits",
  description: "Tests wait for observable conditions with bounded deadlines, and their waits await what they ask",
  run: async ({ workspaceRoot, fix }) => {
    const baselinePath = join(workspaceRoot, BASELINE);
    const baseline = readBaseline(baselinePath);
    const byFile = new Map<string, Finding[]>();
    for (const finding of collectTestWaitsFindings(workspaceRoot)) {
      const file = finding.file!;
      const entries = byFile.get(file) ?? [];
      entries.push(finding);
      byFile.set(file, entries);
    }
    const failures: Finding[] = collectAsyncConditionFindings(workspaceRoot).map((finding) => ({
      ...finding,
      file: join(workspaceRoot, finding.file!),
    }));
    for (const [file, findings] of byFile) {
      if (findings.length > (baseline.get(file) ?? 0))
        failures.push(...findings.map((finding) => ({ ...finding, file: join(workspaceRoot, file) })));
    }
    let lowered = false;
    for (const [file, count] of baseline) {
      const actual = byFile.get(file)?.length ?? 0;
      if (actual >= count) continue;
      if (fix) {
        if (actual === 0) baseline.delete(file);
        else baseline.set(file, actual);
        lowered = true;
      } else {
        failures.push({
          file: baselinePath,
          message: `${file} has ${actual} finding(s), below its baseline of ${count}; lower/remove the entry (bun scripts/check.ts test-waits --fix).`,
        });
      }
    }
    if (lowered) writeFileSync(baselinePath, formatBaseline(baseline));
    return failures;
  },
};
