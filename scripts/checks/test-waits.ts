import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { packageRoots, siteRoots } from "../workspace";
import { listFiles, localFunctions, parseSource } from "./files";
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

type Lookup = (name: ts.Identifier) => ts.FunctionLikeDeclaration | undefined;

const lookupIn = (sourceFile: ts.SourceFile): Lookup => {
  const bodies = localFunctions(sourceFile);
  return (name) => {
    const fn = bodies(name)?.parent;
    return fn && ts.isFunctionLike(fn) ? (fn as ts.FunctionLikeDeclaration) : undefined;
  };
};

/** The function a relative import of `name` names, with the lookup of the file that declares it. */
const imported = (file: string, name: ts.Identifier): { fn: ts.FunctionLikeDeclaration; lookup: Lookup } | undefined => {
  for (const statement of name.getSourceFile().statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const from = statement.moduleSpecifier.text;
    const named = statement.importClause?.namedBindings;
    if (!from.startsWith(".") || !named || !ts.isNamedImports(named)) continue;
    const element = named.elements.find((entry) => entry.name.text === name.text);
    if (!element) continue;
    const target = ["", ".ts", ".tsx", ".js", "/index.ts"]
      .map((ending) => join(dirname(file), from) + ending)
      .find((path) => /\.[cm]?[jt]sx?$/.test(path) && existsSync(path));
    if (!target) return undefined;
    const { sourceFile } = parseSource(target, readFileSync(target, "utf8"));
    const wanted = (element.propertyName ?? element.name).text;
    for (const declared of sourceFile.statements) {
      if (ts.isFunctionDeclaration(declared) && declared.name?.text === wanted) return { fn: declared, lookup: lookupIn(sourceFile) };
      if (!ts.isVariableStatement(declared)) continue;
      for (const { name: binding, initializer } of declared.declarationList.declarations)
        if (ts.isIdentifier(binding) && binding.text === wanted && initializer && ts.isFunctionLike(initializer))
          return { fn: initializer as ts.FunctionLikeDeclaration, lookup: lookupIn(sourceFile) };
    }
  }
  return undefined;
};

/** Whether calling `fn` gives a promise: it is `async`, or one of its results is one. */
const returnsPromise = (fn: ts.FunctionLikeDeclaration, lookup: Lookup, seen: Set<ts.Node>): boolean => {
  if (seen.has(fn)) return false;
  seen.add(fn);
  if (fn.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)) return true;
  if (!fn.body) return false;
  if (!ts.isBlock(fn.body)) return isPromise(fn.body, lookup, seen);
  const returned = (node: ts.Node): boolean => {
    if (ts.isFunctionLike(node)) return false;
    if (ts.isReturnStatement(node)) return node.expression !== undefined && isPromise(node.expression, lookup, seen);
    return ts.forEachChild(node, returned) ?? false;
  };
  return ts.forEachChild(fn.body, returned) ?? false;
};

const isPromise = (value: ts.Expression, lookup: Lookup, seen: Set<ts.Node>): boolean => {
  if (ts.isParenthesizedExpression(value) || ts.isAsExpression(value) || ts.isNonNullExpression(value))
    return isPromise(value.expression, lookup, seen);
  if (ts.isConditionalExpression(value)) return isPromise(value.whenTrue, lookup, seen) || isPromise(value.whenFalse, lookup, seen);
  if (ts.isBinaryExpression(value)) return isPromise(value.right, lookup, seen) || isPromise(value.left, lookup, seen);
  if (ts.isNewExpression(value)) return value.expression.getText() === "Promise";
  if (!ts.isCallExpression(value)) return false;
  const callee = value.expression;
  if (callee.kind === ts.SyntaxKind.ImportKeyword) return true;
  if (ts.isPropertyAccessExpression(callee))
    return callee.expression.getText() === "Promise" || ["then", "catch", "finally"].includes(callee.name.text);
  if (!ts.isIdentifier(callee)) return false;
  if (callee.text === "fetch") return true;
  const fn = lookup(callee);
  return fn !== undefined && returnsPromise(fn, lookup, seen);
};

/** Asynchronous conditions in waits that do not await them. There is no baseline and no opt-out for these. */
export const checkAsyncConditions = (file: string, source: string, path = file): Finding[] => {
  if (!waitCall.test(source)) return [];
  const { sourceFile, findings } = parseSource(file, source);
  const lookup = lookupIn(sourceFile);
  const asynchronous = (condition: ts.Expression): boolean => {
    if (ts.isArrowFunction(condition) || ts.isFunctionExpression(condition)) return returnsPromise(condition, lookup, new Set());
    if (ts.isStringLiteralLike(condition) || ts.isTemplateExpression(condition)) return promiseText.test(condition.getText());
    if (!ts.isIdentifier(condition)) return false;
    const local = lookup(condition);
    if (local) return returnsPromise(local, lookup, new Set());
    const other = imported(path, condition);
    return other !== undefined && returnsPromise(other.fn, other.lookup, new Set());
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
