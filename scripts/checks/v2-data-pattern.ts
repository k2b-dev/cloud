import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { parseSource } from "./files";
import type { Finding, Rule } from "./rule";
import { v2Screens } from "./v2-native-form-controls";

/** One file per package, so migrations of different packages never touch the same lines. */
const BASELINE = "scripts/checks/v2-data-pattern.baseline";
const packageOf = (file: string) => file.split("/")[1]!;
const BUSY =
  /busy|saving|loading|pending|submitting|sending|working|deleting|removing|creating|updating|running|importing|exporting|uploading|refreshing|fetching/i;
const TRANSPORT = new Set(["$get", "$post", "$put", "$patch", "$delete"]);

const QUERY_MODULE = "@k2b/stdlib/solid";
const QUERY_CALLS = new Set(["create", "createInfinite"]);

/**
 * One finding per busy signal, only when the same file also calls a raw transport; and one per `query.create` or
 * `query.createInfinite` that has neither `initial` (the server's data for the first picture) nor `enabled` (a load
 * that waits for an interaction, such as a dialog opening): the first picture never waits for a client fetch (#5101).
 */
export const dataPatternFindings = (file: string, source: string): Finding[] => {
  const { sourceFile, findings } = parseSource(file, source);
  if (findings.length) return findings;
  let transport: string | undefined;
  const signals: { name: string; line: number }[] = [];
  const queries: { call: string; line: number }[] = [];
  // the local names `query` from stdlib goes by in this file (`import { query as queries }`)
  const queryNames = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (statement.moduleSpecifier.text !== QUERY_MODULE) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements)
      if ((element.propertyName ?? element.name).text === "query" && !element.isTypeOnly) queryNames.add(element.name.text);
  }
  const lineOf = (node: ts.Node) => sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      queryNames.has(node.expression.expression.text) &&
      QUERY_CALLS.has(node.expression.name.text)
    ) {
      const options = node.arguments[0];
      // options built elsewhere (a variable, a spread) cannot be read here and pass
      if (options && ts.isObjectLiteralExpression(options)) {
        const named = new Set(
          options.properties.flatMap((property) =>
            property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ? [property.name.text] : [],
          ),
        );
        const spreads = options.properties.some(ts.isSpreadAssignment);
        if (!spreads && !named.has("initial") && !named.has("enabled"))
          queries.push({ call: `query.${node.expression.name.text}`, line: lineOf(node) });
      }
    }
    if (ts.isCallExpression(node)) {
      const call = node.expression;
      if (ts.isIdentifier(call) && call.text === "fetch") transport ??= "fetch";
      else if (ts.isPropertyAccessExpression(call) && TRANSPORT.has(call.name.text)) transport ??= call.name.text;
      else if (
        ts.isElementAccessExpression(call) &&
        ts.isStringLiteral(call.argumentExpression) &&
        TRANSPORT.has(call.argumentExpression.text)
      )
        transport ??= call.argumentExpression.text;
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isArrayBindingPattern(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      ts.isIdentifier(node.initializer.expression) &&
      node.initializer.expression.text === "createSignal"
    ) {
      const name = node.name.elements
        .slice(0, 2)
        .flatMap((element) => (ts.isBindingElement(element) && ts.isIdentifier(element.name) ? [element.name.text] : []))
        .find((name) => BUSY.test(name));
      if (name) signals.push({ name, line: lineOf(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  const first = queries.map(({ call, line }) => ({
    file,
    line,
    message: `${call} has no initial: render the first picture from the server's data (initial), or tie a load that waits for an interaction to enabled; never a client fetch on first paint (#5101)`,
  }));
  if (!transport) return first;
  return [
    ...signals.map(({ name, line }) => ({
      file,
      line,
      message: `${name} is a hand-made busy signal beside a raw ${transport}: load with query.create/createInfinite and change with mutation.create bound to Button mutation (docs: /en/docs/frontend/server-backed-island-state)`,
    })),
    ...first,
  ].sort((left, right) => left.line - right.line);
};

export const collectV2DataPatternFindings = (workspaceRoot: string): Map<string, Finding[]> => {
  const byFile = new Map<string, Finding[]>();
  for (const { file, source } of v2Screens(workspaceRoot)) {
    const findings = dataPatternFindings(file, source);
    if (findings.length) byFile.set(file, findings);
  }
  return byFile;
};

const BASELINE_HEADER = [
  "# v2 screens with hand-made busy signals beside raw transports, or queries without server data (#5101): <file> | <count>.",
  "# Every package has its own list. The lists only shrink and must be gone to close #5080.",
  "# The rule never raises counts or adds entries.",
  "# `bun scripts/check.ts v2-data-pattern --fix` lowers or removes entries whose findings are gone.",
];
export const formatBaseline = (counts: ReadonlyMap<string, number>): string =>
  `${[...BASELINE_HEADER, ...[...counts].map(([file, count]) => `${file} | ${count}`).sort()].join("\n")}\n`;

const readBaseline = (directory: string): Map<string, number> => {
  const counts = new Map<string, number>();
  if (!existsSync(directory)) return counts;
  for (const name of readdirSync(directory).sort()) {
    for (const line of readFileSync(join(directory, name), "utf8").split("\n")) {
      if (!line.trim() || line.startsWith("#")) continue;
      const match = /^(.+) \| ([1-9]\d*)$/.exec(line);
      if (!match || packageOf(match[1]!) !== name) throw new Error(`Invalid v2-data-pattern baseline entry in ${name}: ${line}`);
      counts.set(match[1]!, Number(match[2]));
    }
  }
  return counts;
};

export const rule: Rule = {
  name: "v2-data-pattern",
  description:
    "v2 islands load through queries that start from server data and change through mutations, not hand-made busy signals beside raw transports",
  run: async ({ workspaceRoot, fix }) => {
    const directory = join(workspaceRoot, BASELINE);
    const baseline = readBaseline(directory);
    const byFile = collectV2DataPatternFindings(workspaceRoot);
    const failures: Finding[] = [];
    for (const [file, findings] of byFile) if (findings.length > (baseline.get(file) ?? 0)) failures.push(...findings);
    const lowered = new Set<string>();
    for (const [file, count] of baseline) {
      const actual = byFile.get(file)?.length ?? 0;
      if (actual >= count) continue;
      if (fix) {
        if (actual === 0) baseline.delete(file);
        else baseline.set(file, actual);
        lowered.add(packageOf(file));
      } else {
        failures.push({
          file: `${BASELINE}/${packageOf(file)}`,
          message: `${file} has ${actual} finding(s), below its baseline of ${count}; lower the entry (bun scripts/check.ts v2-data-pattern --fix).`,
        });
      }
    }
    for (const name of lowered) {
      const left = new Map([...baseline].filter(([file]) => packageOf(file) === name));
      if (left.size) writeFileSync(join(directory, name), formatBaseline(left));
      else rmSync(join(directory, name));
    }
    return failures;
  },
};
