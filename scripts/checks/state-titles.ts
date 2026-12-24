import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { inPackageFolder, packageRoots, siteRoots } from "../workspace";
import { isTestFile, listFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * An empty or failed place says what is the matter in a few words, and then what a person can do or expect in one
 * sentence: a motif, a title, a sentence (the approved placeholder design). This rule finds `Empty`, `Failed` and
 * `Placeholder` without a `title`, and an `empty` object of a table or a list without one.
 *
 * It leaves alone what is one quiet line and no place: `quiet`, a `Placeholder` that loads or stands `inline` or to the
 * left. `Done` shows a check without words, and "Nothing selected" (`detailEmpty`) stays one line. A menu, a list of
 * suggestions and the end of a list draw one quiet line by themselves; such a call takes `quiet` or stays in the
 * baseline. The baseline lists the known places, and a resolved line only warns, so work on two apps at a time does
 * not block each other.
 */
export type StateTitleFinding = { file: string; line: number; key: string; message: string };
const BASELINE = "scripts/checks/state-titles.baseline";
const LIBRARIES = /^packages\/(?:ui|editor|ssr|stdlib)\//;
const STATE = /^(?:Empty|Failed|Placeholder)$/;

const inScope = (file: string) =>
  (inPackageFolder(file, "src") || /^(?:apps\/cloud\/pwas\/[^/]+|apps\/notes)\/src\//.test(file)) &&
  file.endsWith(".tsx") &&
  !LIBRARIES.test(file) &&
  !isTestFile(file) &&
  !/\.browser-(?:harness|fixture)\.|\.fixture\.|(?:^|\/)(?:dist|__tests__|test|tests)\//.test(file);

const MESSAGE = (what: string) =>
  `${what} has no title. Say what is the matter in a few words in \`title\`, and what a person can do or expect in the sentence. A line in a menu or a sidebar takes \`quiet\`.`;

const attribute = (opening: ts.JsxOpeningLikeElement, name: string) =>
  opening.attributes.properties.find((entry): entry is ts.JsxAttribute => ts.isJsxAttribute(entry) && entry.name.getText() === name);

/** Whether the call draws one quiet line, or takes its words from elsewhere. */
const isQuiet = (opening: ts.JsxOpeningLikeElement, name: string): boolean => {
  if (opening.attributes.properties.some(ts.isJsxSpreadAttribute)) return true;
  if (attribute(opening, "quiet")) return true;
  if (name !== "Placeholder") return false;
  const says = (key: string, value: string) => attribute(opening, key)?.initializer?.getText().includes(`"${value}"`) ?? false;
  return says("state", "loading") || says("variant", "inline") || says("align", "left");
};

export const checkStateTitleSource = (file: string, source: string): StateTitleFinding[] => {
  if (!inScope(file)) return [];
  const { sourceFile, findings: unparsed } = parseSource(file, source);
  const findings: StateTitleFinding[] = unparsed.map(({ line = 1, message }) => ({
    file,
    line,
    key: `${file} | parse ${message}`,
    message,
  }));
  const add = (node: ts.Node, what: string) =>
    findings.push({
      file,
      line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
      key: `${file} | ${what}`,
      message: MESSAGE(what),
    });
  /** Every object an `empty` attribute can hold, through conditions. */
  const objects = (part: ts.Node): void => {
    if (ts.isObjectLiteralExpression(part)) {
      const has = (name: string) => part.properties.some((entry) => entry.name?.getText() === name);
      if (has("text") && !has("title") && !has("quiet") && !part.properties.some(ts.isSpreadAssignment)) add(part, "empty");
    } else if (ts.isJsxExpression(part) || ts.isParenthesizedExpression(part)) part.expression && objects(part.expression);
    else if (ts.isConditionalExpression(part)) [part.whenTrue, part.whenFalse].forEach(objects);
    else if (ts.isBinaryExpression(part)) objects(part.right);
  };
  const visit = (node: ts.Node): void => {
    const opening = ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node) ? node : undefined;
    const name = opening?.tagName.getText();
    if (opening && name && STATE.test(name) && !attribute(opening, "title") && !isQuiet(opening, name)) add(opening, name);
    if (ts.isJsxAttribute(node) && node.name.getText() === "empty" && node.initializer) objects(node.initializer);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
};

export const collectStateTitleFindings = (workspaceRoot: string): StateTitleFinding[] =>
  [...packageRoots, ...siteRoots]
    .map((folder) => join(workspaceRoot, folder))
    .filter((folder) => existsSync(folder))
    .flatMap((folder) => listFiles(folder, /\.tsx$/))
    .sort()
    .flatMap((path) => {
      const file = relative(workspaceRoot, path);
      return inScope(file) ? checkStateTitleSource(file, readFileSync(path, "utf8")) : [];
    });

const HEADER = [
  "# Known empty and failed places without a title.",
  "# One occurrence per line: <file> | <Empty|Failed|Placeholder|empty>.",
  "# The rule never adds lines; `bun scripts/check.ts state-titles --fix` removes resolved findings.",
];
export const formatBaseline = (keys: readonly string[]): string => `${[...HEADER, ...[...keys].sort()].join("\n")}\n`;

export const rule: Rule = {
  name: "state-titles",
  description: "Empty and failed places name what is the matter in a title above their sentence",
  run: async ({ workspaceRoot, fix, flags }) => {
    const baselinePath = join(workspaceRoot, BASELINE);
    const lines = existsSync(baselinePath) ? readFileSync(baselinePath, "utf8").split("\n") : [];
    const remaining = new Map<string, number>();
    for (const line of lines.map((line) => line.trim()).filter((line) => line && !line.startsWith("#")))
      remaining.set(line, (remaining.get(line) ?? 0) + 1);
    const known: StateTitleFinding[] = [];
    const failures: Finding[] = [];
    for (const finding of collectStateTitleFindings(workspaceRoot)) {
      const count = remaining.get(finding.key) ?? 0;
      if (count > 0) {
        remaining.set(finding.key, count - 1);
        known.push(finding);
      } else failures.push({ file: join(workspaceRoot, finding.file), line: finding.line, message: finding.message });
    }
    const stale = [...remaining.values()].reduce((sum, count) => sum + count, 0);
    if (stale > 0 && fix) writeFileSync(baselinePath, formatBaseline(known.map((finding) => finding.key)));
    else if (stale > 0) console.warn(`warn  state-titles: ${stale} resolved line(s) in ${BASELINE}; remove them with --fix`);
    if (known.length > 0) {
      console.warn(`warn  state-titles: ${known.length} known finding(s) in ${BASELINE}; list them with --warnings`);
      if (flags.has("--warnings")) for (const finding of known) console.warn(`  - ${finding.file}:${finding.line} ${finding.message}`);
    }
    return failures;
  },
};
