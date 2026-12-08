import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { isDirectory, isTestFile, listFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

/** One file per package, so conversions of different packages never touch the same lines. */
const BASELINE = "scripts/checks/live-create.baseline";
const packageOf = (file: string) => file.split("/")[1]!;
const DOCS = "/en/docs/frontend/realtime-ui#follow-a-channel-from-an-island";
const LIVE_MODULE = "@k2b/cloud/browser/live";

/**
 * Application browser code, where a channel is followed from a component: every `.tsx` file (islands, screens,
 * dialogs) and every file under a `frontend/`, `pwa/` or `v2/` directory of a package's `src`. `@k2b/ui` has no live
 * channels; Cloud's own browser modules build `live.create` on `liveConnection`.
 */
export const inScope = (file: string): boolean => {
  const match = /^packages\/([^/]+)\/src\/(.+)$/.exec(file);
  if (!match || match[1] === "ui" || !/\.tsx?$/.test(file) || isTestFile(file)) return false;
  return file.endsWith(".tsx") || /(?:^|\/)(?:frontend|pwa|v2)\//.test(match[2]!);
};

/** Lines that call `liveConnection(…)` of `@k2b/cloud/browser/live` directly, also under an alias of its import. */
export const liveConnectionCalls = (file: string, source: string): Finding[] => {
  if (!source.includes("liveConnection")) return [];
  const { sourceFile, findings } = parseSource(file, source);
  if (findings.length) return findings;
  const names = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (statement.moduleSpecifier.text !== LIVE_MODULE || statement.importClause?.isTypeOnly) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements)
      if ((element.propertyName ?? element.name).text === "liveConnection" && !element.isTypeOnly) names.add(element.name.text);
  }
  const found: Finding[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && names.has(node.expression.text))
      found.push({
        file,
        line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
        message: `follow a live channel from a component with live.create from @k2b/cloud/browser/live, which awaits its reads before the cursor moves, reports a status, and ends with its owner; not with a hand-written liveConnection subscription (docs: ${DOCS})`,
      });
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
};

export const collectLiveConnectionCalls = (workspaceRoot: string): Map<string, Finding[]> => {
  const byFile = new Map<string, Finding[]>();
  const packages = join(workspaceRoot, "packages");
  if (!isDirectory(packages)) return byFile;
  for (const name of readdirSync(packages).sort()) {
    const src = join(packages, name, "src");
    if (!isDirectory(src)) continue;
    for (const path of listFiles(src, /\.tsx?$/)) {
      const file = relative(workspaceRoot, path);
      if (!inScope(file)) continue;
      const calls = liveConnectionCalls(file, readFileSync(path, "utf8"));
      if (calls.length) byFile.set(file, calls);
    }
  }
  return byFile;
};

/**
 * Compares the calls with the baseline: a file with more calls than its entry fails with each call; a file with fewer
 * fails until its entry is lowered (`fix` lowers it and returns the packages whose list changed).
 */
export const judge = (
  byFile: ReadonlyMap<string, Finding[]>,
  baseline: Map<string, number>,
  fix: boolean,
): { failures: Finding[]; lowered: Set<string> } => {
  const failures: Finding[] = [];
  for (const [file, calls] of byFile) if (calls.length > (baseline.get(file) ?? 0)) failures.push(...calls);
  const lowered = new Set<string>();
  for (const [file, count] of [...baseline]) {
    const actual = byFile.get(file)?.length ?? 0;
    if (actual >= count) continue;
    if (fix) {
      if (actual === 0) baseline.delete(file);
      else baseline.set(file, actual);
      lowered.add(packageOf(file));
    } else
      failures.push({
        file: `${BASELINE}/${packageOf(file)}`,
        message: `${file} has ${actual} liveConnection call(s), below its baseline of ${count}; lower the entry (bun scripts/check.ts live-create --fix).`,
      });
  }
  return { failures, lowered };
};

const BASELINE_HEADER = [
  "# Components that still follow a live channel with a hand-written liveConnection subscription instead of live.create: <file> | <count>.",
  "# Every package has its own list. The lists only shrink; the rule never raises counts or adds entries.",
  "# `bun scripts/check.ts live-create --fix` lowers or removes entries whose calls are gone.",
];
export const formatBaseline = (counts: ReadonlyMap<string, number>): string =>
  `${[...BASELINE_HEADER, ...[...counts].map(([file, count]) => `${file} | ${count}`).sort()].join("\n")}\n`;

export const parseBaseline = (name: string, text: string): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const line of text.split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const match = /^(.+) \| ([1-9]\d*)$/.exec(line);
    if (!match || packageOf(match[1]!) !== name) throw new Error(`Invalid live-create baseline entry in ${name}: ${line}`);
    counts.set(match[1]!, Number(match[2]));
  }
  return counts;
};

export const rule: Rule = {
  name: "live-create",
  description: "components follow live channels with live.create, not hand-written liveConnection subscriptions",
  run: async ({ workspaceRoot, fix }) => {
    const directory = join(workspaceRoot, BASELINE);
    const baseline = new Map<string, number>();
    if (existsSync(directory))
      for (const name of readdirSync(directory).sort())
        for (const [file, count] of parseBaseline(name, readFileSync(join(directory, name), "utf8"))) baseline.set(file, count);
    const { failures, lowered } = judge(collectLiveConnectionCalls(workspaceRoot), baseline, fix);
    for (const name of lowered) {
      const left = new Map([...baseline].filter(([file]) => packageOf(file) === name));
      if (left.size) writeFileSync(join(directory, name), formatBaseline(left));
      else rmSync(join(directory, name));
    }
    return failures;
  },
};
