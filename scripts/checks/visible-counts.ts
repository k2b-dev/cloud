import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { workspacePackages } from "../workspace";
import { listFiles, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * A browser test that counts rows, items or segments counts what the DOM holds, not what a person sees. Components keep
 * parts they do not draw at this size (a table's phone rows beside its table, a month cell's rows for other heights),
 * so a raw count passes or fails for the wrong reason. Tests count what is drawn: `visibleCount(locator)` or
 * `visibleTexts(locator)` from `@k2b/ui/v2/testing`, a `:visible` selector, or `locator.filter({ visible: true })`.
 * A count of every form on purpose (the size of the DOM) says why: `// all-forms: <reason>`.
 */
export const BASELINE = "scripts/checks/visible-counts.baseline";
const MESSAGE =
  "Count what a person sees: visibleCount(locator)/visibleTexts(locator) from @k2b/ui/v2/testing, a :visible selector or filter({ visible: true }); a count of every form on purpose says // all-forms: <reason>";
const BROWSER_TEST = /(?:\.browser\.test\.tsx?|\.browser-suite\.tsx?|\.browser-harness\.tsx)$/;
/** The parts a list, tree, table or calendar repeats: its rows, items and segments. */
const PART =
  /(?:\.k2-row\b(?!-)|\.k2b?-[\w-]+__(?:row|item|segment|more)\b(?!-)|\.[\w-]+-item\b(?!-)|role=\\?["']?(?:row|listitem|option)\b|getByRole\(\s*["'](?:row|listitem|option)["'])/;
/** Where the counted elements are chosen: the last locator or role query before a count, in its statement. */
const QUERY = /(?:\.locator|getByRole|querySelectorAll)\(/g;
/** A count of matched elements: Playwright's `count()` and `toHaveCount`, or a DOM list's `length`. */
const COUNT = /\.count\(\s*\)|\.toHaveCount\(|querySelectorAll\([^;]*?\)\s*\.length\b/g;
const VISIBLE = /:visible\b|visible:\s*true|visibleCount\(|visibleTexts\(|getClientRects\(\)|checkVisibility\(/;
const OPT_OUT = /\/\/\s*all-forms:\s*\S/;
const header = [
  "# Known counts of list, row and segment parts that may include parts a person does not see, one per file: <file> | <count>.",
  "# A file may only lose them; `bun scripts/check.ts visible-counts --fix` lowers or removes entries.",
];

/** Lines of every count of repeated parts in one source that may count parts a person does not see. */
export const hiddenPartCounts = (source: string): number[] => {
  const lines = source.split("\n");
  const found: number[] = [];
  for (const match of source.matchAll(COUNT)) {
    const at = match.index ?? 0;
    // the statement around the count: from the end of the one before to the end of this one
    const start = source.lastIndexOf(";", at) + 1;
    const end = source.indexOf(";", at);
    const statement = source.slice(start, end === -1 ? source.length : end);
    // the counted chain: from the last query before the count to the count itself
    const before = source.slice(start, at + match[0].length);
    const queries = [...before.matchAll(QUERY)];
    const chain = queries.length ? before.slice(queries.at(-1)!.index) : "";
    if (!PART.test(chain) || VISIBLE.test(statement)) continue;
    const line = source.slice(0, at).split("\n").length;
    const firstLine = source.slice(0, start).split("\n").length;
    // the reason stands on a line of the statement or on the line above it
    if (lines.slice(Math.max(0, firstLine - 2), line).some((text) => OPT_OUT.test(text))) continue;
    if (!found.includes(line)) found.push(line);
  }
  return found;
};

const readBaseline = (path: string): Map<string, number> => {
  const baseline = new Map<string, number>();
  if (!existsSync(path)) return baseline;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const match = /^(\S+) \| (\d+)$/.exec(line);
    if (!match) throw new Error(`Invalid visible-counts baseline entry: ${line}`);
    baseline.set(match[1]!, Number(match[2]));
  }
  return baseline;
};

export const writeBaseline = (path: string, baseline: ReadonlyMap<string, number>) =>
  writeFileSync(
    path,
    `${[
      ...header,
      ...[...baseline]
        .filter(([, count]) => count > 0)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([file, count]) => `${file} | ${count}`),
    ].join("\n")}\n`,
  );

/** Every browser test file with counts of repeated parts that may include hidden ones, by its path from the root. */
export const collectVisibleCounts = (workspaceRoot: string): Map<string, number[]> => {
  const counts = new Map<string, number[]>();
  for (const root of [...workspacePackages(workspaceRoot), "scripts", "tests"]) {
    for (const path of listFiles(join(workspaceRoot, root), sourceFilePattern)) {
      if (!BROWSER_TEST.test(path)) continue;
      const lines = hiddenPartCounts(readFileSync(path, "utf8"));
      if (lines.length > 0) counts.set(relative(workspaceRoot, path), lines);
    }
  }
  return counts;
};

export const rule: Rule = {
  name: "visible-counts",
  description: "Browser tests count the rows, items and segments a person sees, not parts a component keeps hidden",
  run: async ({ workspaceRoot, fix }) => {
    const baselinePath = join(workspaceRoot, BASELINE);
    const baseline = readBaseline(baselinePath);
    const counts = collectVisibleCounts(workspaceRoot);
    const findings: Finding[] = [];
    for (const [file, lines] of counts) {
      const allowed = baseline.get(file) ?? 0;
      if (lines.length > allowed)
        findings.push({ file, line: lines[allowed], message: `${MESSAGE} (${lines.length} in this file, ${allowed} allowed)` });
    }
    const lowered = new Map(baseline);
    for (const [file, allowed] of baseline) {
      const count = counts.get(file)?.length ?? 0;
      if (count >= allowed) continue;
      lowered.set(file, count);
      if (!fix) findings.push({ file, message: `has ${count} of ${allowed} allowed counts; lower its entry in ${BASELINE} (--fix)` });
    }
    if (fix && [...lowered].some(([file, count]) => baseline.get(file) !== count)) writeBaseline(baselinePath, lowered);
    return findings;
  },
};
