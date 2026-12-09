/**
 * An application does not look up another application by its ID: `getCapabilityCatalogApp("mail")` in Spaces ties
 * Spaces to Mail, so a third-party app offering the same feature is never found and a renamed or missing app fails
 * quietly. Discover providers through a manifest role instead, as with `messageDraftProviders` (#4777).
 *
 * A call whose first argument is a quoted app ID other than the package's own is a finding. Known calls stay in the
 * baseline, one line per call as `"<file>: <app>"` (a JSON string) with an optional reason after ` # `; the counts
 * only go down. Tests are not checked: they name the fixture apps they build.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "@typescript/typescript6";
import { isTestFile, listFiles } from "./files";
import type { Finding, Rule } from "./rule";

const BASELINE = "scripts/checks/app-catalog-by-name.baseline";
const CALL = "getCapabilityCatalogApp";

type Entry = { key: string; reason: string };
const LINE = /^("(?:[^"\\]|\\.)*")(?:\s+#\s+(.*))?$/;
const readBaseline = (path: string): Entry[] =>
  existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line, index) => {
          if (!line.trim() || line.startsWith("#")) return [];
          const match = line.trim().match(LINE);
          if (!match) throw new Error(`${BASELINE}:${index + 1} is no JSON string with an optional " # reason": ${line}`);
          return [{ key: JSON.parse(match[1]!) as string, reason: match[2]?.trim() ?? "" }];
        })
    : [];
const HEADER = [
  '# Known lookups of another app by its ID, one line per call as "<file>: <app>" (a JSON string), an optional',
  "# reason after ` # `. Counts only go down; `bun scripts/check.ts app-catalog-by-name --fix` removes lines whose call is gone.",
];
const formatBaseline = (entries: readonly Entry[]): string =>
  `${[...HEADER, ...entries.map(({ key, reason }) => `${JSON.stringify(key)}${reason ? ` # ${reason}` : ""}`).sort()].join("\n")}\n`;

/** The catalog lookups of one source file that name an app other than `ownApp`, with their lines. */
export const namedLookups = (file: string, source: string, ownApp: string): { app: string; line: number }[] => {
  if (!source.includes(CALL)) return [];
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: { app: string; line: number }[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
      const [first] = node.arguments;
      if (name === CALL && first && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)) && first.text !== ownApp)
        found.push({ app: first.text, line: ast.getLineAndCharacterOfPosition(first.getStart(ast)).line + 1 });
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return found;
};

export const rule: Rule = {
  name: "app-catalog-by-name",
  description: "An application discovers other applications through a manifest role, never by their ID",
  run: async ({ workspaceRoot, fix }) => {
    const baselinePath = join(workspaceRoot, BASELINE);
    let remaining: Entry[];
    try {
      remaining = readBaseline(baselinePath);
    } catch (error) {
      return [{ file: baselinePath, message: error instanceof Error ? error.message : String(error) }];
    }
    const kept: Entry[] = [];
    const failures: Finding[] = [];
    const files = listFiles(join(workspaceRoot, "packages"), /\.tsx?$/).filter((path) => {
      const parts = relative(workspaceRoot, path).split(sep);
      return parts[0] === "packages" && parts[2] === "src" && !isTestFile(path);
    });
    for (const path of files) {
      const file = relative(workspaceRoot, path).split(sep).join("/");
      const ownApp = file.split("/")[1]!;
      for (const lookup of namedLookups(file, readFileSync(path, "utf8"), ownApp)) {
        const key = `${file}: ${lookup.app}`;
        const at = remaining.findIndex((entry) => entry.key === key);
        if (at >= 0) kept.push(...remaining.splice(at, 1));
        else
          failures.push({
            file: path,
            line: lookup.line,
            message: `${CALL}("${lookup.app}") looks up another app by its ID: discover it through a manifest role, as messageDraftProviders does, or add "${key}" with its reason to ${BASELINE}.`,
          });
      }
    }
    if (remaining.length > 0 && fix) writeFileSync(baselinePath, formatBaseline(kept));
    else
      for (const entry of remaining)
        failures.push({
          file: baselinePath,
          message: `Fixed: remove “${entry.key}” from the baseline (bun scripts/check.ts app-catalog-by-name --fix).`,
        });
    return failures;
  },
};
