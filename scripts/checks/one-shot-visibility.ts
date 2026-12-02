import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { workspacePackages } from "../workspace";
import { listFiles, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * `locator.isVisible()` and `isHidden()` read the page once and do not wait. Asserted right after an action, the
 * result depends on how fast the browser renders, and WebKit in CI is slower than a laptop. Browser tests wait for the
 * state instead: `await locator.waitFor({ state: "visible" })` or `{ state: "hidden" }`.
 */
export const BASELINE = "scripts/checks/one-shot-visibility.baseline";
const MESSAGE =
  'One-shot visibility assertion: isVisible()/isHidden() do not wait. Use await locator.waitFor({ state: "visible" }) or { state: "hidden" }';
// `expect(await <locator>.isVisible()).toBe(…)` and its relatives, within one statement.
const ASSERTION = /expect\(\s*await\s+[^;]*?\.is(?:Visible|Hidden)\(\s*\)\s*,?\s*\)\s*\.(?:not\.)?(?:toBe|toEqual|toBeTrue|toBeFalse)\(/g;
const BROWSER_TEST = /(?:\.browser\.test\.tsx?|\.browser-suite\.tsx?|\.browser-harness\.tsx)$/;
const header = [
  "# Known one-shot visibility assertions, one per file: <file> | <count>.",
  "# A file may only lose them; `bun scripts/check.ts one-shot-visibility --fix` lowers or removes entries.",
];

/** Lines of every one-shot visibility assertion in one source. */
export const oneShotAssertions = (source: string): number[] =>
  [...source.matchAll(ASSERTION)].map((match) => source.slice(0, match.index).split("\n").length);

const readBaseline = (path: string): Map<string, number> => {
  const baseline = new Map<string, number>();
  if (!existsSync(path)) return baseline;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const match = /^(\S+) \| (\d+)$/.exec(line);
    if (!match) throw new Error(`Invalid one-shot-visibility baseline entry: ${line}`);
    baseline.set(match[1]!, Number(match[2]));
  }
  return baseline;
};

const writeBaseline = (path: string, baseline: ReadonlyMap<string, number>) =>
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

export const rule: Rule = {
  name: "one-shot-visibility",
  description: "Browser tests wait for visibility (locator.waitFor) instead of asserting a one-shot isVisible()/isHidden()",
  run: async ({ workspaceRoot, fix }) => {
    const baselinePath = join(workspaceRoot, BASELINE);
    const baseline = readBaseline(baselinePath);
    const counts = new Map<string, number[]>();
    for (const root of [...workspacePackages(workspaceRoot), "scripts", "tests"]) {
      for (const path of listFiles(join(workspaceRoot, root), sourceFilePattern)) {
        if (!BROWSER_TEST.test(path)) continue;
        const lines = oneShotAssertions(readFileSync(path, "utf8"));
        if (lines.length > 0) counts.set(relative(workspaceRoot, path), lines);
      }
    }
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
      if (!fix)
        findings.push({
          file,
          message: `has ${count} of ${allowed} allowed one-shot visibility assertions; lower its entry in ${BASELINE} (--fix)`,
        });
    }
    if (fix && [...lowered].some(([file, count]) => baseline.get(file) !== count)) writeBaseline(baselinePath, lowered);
    return findings;
  },
};
