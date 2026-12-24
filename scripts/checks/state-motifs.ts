import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { inPackageFolder, packageRoots, siteRoots } from "../workspace";
import { isTestFile, listFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * An empty, failed or not-chosen place looks the same in every app: a motif, one sentence, at most one underlined way
 * on, in the middle of the free place (`Empty`, `Failed` and `Placeholder` of @k2b/ui draw it). Apps drew the rest
 * themselves: a grey line of their own, or an icon in a circle. This rule keeps new ones out:
 *
 * - `state`: an element of an app's own with a class that says "empty", "none" or "quiet", with no shared state in it;
 * - `line`: a `Show` over `….length` whose fallback is a line of the app's own instead of a shared state;
 * - `icon`: `icon` or `tone` on `Empty`, on a `Placeholder` that does not load, or in the `empty` and `detailEmpty` of a
 *   table and a workspace: none of them draws an icon; `illustration` names the situation.
 *
 * A menu, a list of suggestions and a lookup show one quiet line by themselves (`Combobox`, `Lookup`, `Select`), so an
 * app never writes one for them. The baseline lists the known places; a resolved line only warns, so work on two apps
 * at a time does not block each other.
 */
export type StateMotifFinding = { file: string; line: number; key: string; message: string };
const BASELINE = "scripts/checks/state-motifs.baseline";
const LIBRARIES = /^packages\/(?:ui|editor|ssr|stdlib)\//;
const SHARED = /^(?:Empty|Failed|Done|Placeholder|ChartState|Loading|DetailEmpty)$/;
const PRIVATE = /(?:^|-|_)(?:empty|none|quiet|nothing|no-?results?|no-?data)(?:$|-|_)/;
/** Utility classes that end in `none` (`flex-none`, `sm:pointer-events-none`, `select-none`). */
const UTILITY =
  /^(?:[\w-]+:)*!?(?:[a-z]+-)*(?:flex|events|outline|select|leading|list|pl|pr|shadow|border|resize|touch|scroll|snap|max-w|max-h|float|clear|transition|animate|transform|appearance|decoration|underline|ring|bg|content|grow|shrink|rounded|blur)-none!?$/;

const inScope = (file: string) =>
  (inPackageFolder(file, "src") || /^(?:apps\/cloud\/pwas\/[^/]+|apps\/notes)\/src\//.test(file)) &&
  file.endsWith(".tsx") &&
  !LIBRARIES.test(file) &&
  !isTestFile(file) &&
  !/\.browser-(?:harness|fixture)\.|\.fixture\.|(?:^|\/)(?:dist|__tests__|test|tests)\//.test(file);

const openingOf = (node: ts.Node) => (ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : undefined);
const nameOf = (node: ts.Node) => openingOf(node)?.tagName.getText();
const ICON = (what: string, name: string) =>
  `${what} draws no icon: name the situation with illustration={<Illustration name="…" />} instead of ${name}, or leave it out for the first entry of a place.`;
/** Properties that hold the state of a table or a workspace as an object. */
const STATE_OBJECT = /^(?:empty|detailEmpty)$/;
const isOwnElement = (name: string | undefined) => !!name && /^[a-z][a-z0-9]*$/.test(name);
/** What stands on a line of its own; a `span` or a `td` is a value inside a line ("none"), not the state of a place. */
const LINE = /^(?:p|div|li|section|Text)$/;

/** Whether the element holds one of the shared states. */
const holdsShared = (node: ts.Node): boolean => {
  const name = nameOf(node);
  if (name && SHARED.test(name)) return true;
  return ts.forEachChild(node, (child) => holdsShared(child) || undefined) ?? false;
};

const attribute = (opening: ts.JsxOpeningLikeElement, name: string) =>
  opening.attributes.properties.find((entry): entry is ts.JsxAttribute => ts.isJsxAttribute(entry) && entry.name.getText() === name);

/** The element a fallback shows first: through parentheses, fragments with one element and nested control flow. */
const rootOf = (node: ts.Node | undefined): ts.Node | undefined => {
  if (!node) return undefined;
  if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) return rootOf(node.expression);
  if (!ts.isJsxFragment(node)) return node;
  const parts = node.children.filter((child) => !ts.isJsxText(child) || child.text.trim());
  return parts.length === 1 ? rootOf(parts[0]) : undefined;
};

export const checkStateMotifSource = (file: string, source: string): StateMotifFinding[] => {
  if (!inScope(file)) return [];
  const { sourceFile, findings: unparsed } = parseSource(file, source);
  const findings: StateMotifFinding[] = unparsed.map(({ line = 1, message }) => ({
    file,
    line,
    key: `${file} | parse | ${message}`,
    message,
  }));
  const seen = new Set<ts.Node>();
  const add = (node: ts.Node, kind: string, detail: string, message: string) => {
    seen.add(node);
    findings.push({
      file,
      line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
      key: `${file} | ${kind} | ${detail}`,
      message,
    });
  };
  const visit = (node: ts.Node): void => {
    const opening = openingOf(node);
    const name = nameOf(node);
    if (opening && (name === "Empty" || (name === "Placeholder" && !attribute(opening, "state")?.getText().includes("loading")))) {
      for (const old of ["icon", "tone"]) {
        const value = attribute(opening, old);
        if (value) add(value, "icon", `${name} ${old}`, ICON(name, old));
      }
    }
    if (ts.isJsxAttribute(node) && STATE_OBJECT.test(node.name.getText())) {
      const objects = (part: ts.Node): void => {
        if (ts.isObjectLiteralExpression(part)) {
          for (const entry of part.properties)
            if (entry.name && /^(?:icon|tone)$/.test(entry.name.getText()))
              add(entry, "icon", `${node.name.getText()} ${entry.name.getText()}`, ICON(node.name.getText(), entry.name.getText()));
        } else if (ts.isJsxExpression(part) || ts.isParenthesizedExpression(part)) part.expression && objects(part.expression);
        else if (ts.isConditionalExpression(part)) [part.whenTrue, part.whenFalse].forEach(objects);
        else if (ts.isBinaryExpression(part)) objects(part.right);
      };
      if (node.initializer) objects(node.initializer);
    }
    if (opening && name === "Show") {
      const when = attribute(opening, "when")?.initializer?.getText() ?? "";
      const root = /\.length\b/.test(when) ? rootOf(attribute(opening, "fallback")?.initializer) : undefined;
      const rootName = root && nameOf(root);
      if (root && rootName && LINE.test(rootName) && !holdsShared(root))
        add(
          root,
          "line",
          `fallback ${rootName}`,
          `A list without entries shows a line of its own here. Use Empty of @k2b/ui/v2: a motif that fits, one sentence, at most one underlined way on.`,
        );
    }
    if (opening && isOwnElement(name) && !seen.has(node)) {
      const own = attribute(opening, "class")?.initializer;
      const token =
        own && ts.isStringLiteral(own)
          ? own.text.split(/\s+/).find((part) => PRIVATE.test(part) && !UTILITY.test(part) && !part.startsWith("k2b-"))
          : undefined;
      if (token && !holdsShared(node))
        add(
          node,
          "state",
          token,
          `"${token}" draws an empty state of its own. Use Empty or Failed of @k2b/ui/v2: a motif that fits, one sentence, at most one underlined way on. A class that means something else takes another name.`,
        );
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
};

export const collectStateMotifFindings = (workspaceRoot: string): StateMotifFinding[] =>
  [...packageRoots, ...siteRoots]
    .map((folder) => join(workspaceRoot, folder))
    .filter((folder) => existsSync(folder))
    .flatMap((folder) => listFiles(folder, /\.tsx$/))
    .sort()
    .flatMap((path) => {
      const file = relative(workspaceRoot, path);
      return inScope(file) ? checkStateMotifSource(file, readFileSync(path, "utf8")) : [];
    });

const HEADER = [
  "# Known empty states an app draws itself, and calls of Empty that still name an icon.",
  "# One occurrence per line: <file> | <state|line|icon> | <detail>.",
  "# The rule never adds lines; `bun scripts/check.ts state-motifs --fix` removes resolved findings.",
];
export const formatBaseline = (keys: readonly string[]): string => `${[...HEADER, ...[...keys].sort()].join("\n")}\n`;

export const rule: Rule = {
  name: "state-motifs",
  description: "Empty and failed places use the shared states with a motif, never a line or a circle of an app's own",
  run: async ({ workspaceRoot, fix, flags }) => {
    const baselinePath = join(workspaceRoot, BASELINE);
    const lines = existsSync(baselinePath) ? readFileSync(baselinePath, "utf8").split("\n") : [];
    const remaining = new Map<string, number>();
    for (const line of lines.map((line) => line.trim()).filter((line) => line && !line.startsWith("#")))
      remaining.set(line, (remaining.get(line) ?? 0) + 1);
    const known: StateMotifFinding[] = [];
    const failures: Finding[] = [];
    for (const finding of collectStateMotifFindings(workspaceRoot)) {
      const count = remaining.get(finding.key) ?? 0;
      if (count > 0) {
        remaining.set(finding.key, count - 1);
        known.push(finding);
      } else failures.push({ file: join(workspaceRoot, finding.file), line: finding.line, message: finding.message });
    }
    const stale = [...remaining.values()].reduce((sum, count) => sum + count, 0);
    if (stale > 0 && fix) writeFileSync(baselinePath, formatBaseline(known.map((finding) => finding.key)));
    else if (stale > 0) console.warn(`warn  state-motifs: ${stale} resolved line(s) in ${BASELINE}; remove them with --fix`);
    if (known.length > 0) {
      console.warn(`warn  state-motifs: ${known.length} known finding(s) in ${BASELINE}; list them with --warnings`);
      if (flags.has("--warnings")) for (const finding of known) console.warn(`  - ${finding.file}:${finding.line} ${finding.message}`);
    }
    return failures;
  },
};
