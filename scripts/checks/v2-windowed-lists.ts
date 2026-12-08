/**
 * A v2 screen never grows a list by a "load more" button: a list that pages is unbounded, so it draws only the rows in
 * view and loads the next page before its end (`VirtualList`, or `Table` with `virtual`, with the query as `paging`,
 * #5064). A finding is a `Button` or `button` whose props or words name a paging step (`loadMore`, `onLoadMore`,
 * `showMore`, `loadOlder`, `fetchNextPage`, …): the rows above it stay in the DOM and grow with every press.
 *
 * Out of scope, and so no finding:
 * - lists without paging whose size is configuration, not user data, such as a space's tags, statuses and wormholes or
 *   a venue's weekly shifts: they stay small by what they are;
 * - a whole list a server reads without a limit: a button is all a rule can see, the server's limit is the owning
 *   app's (#5064 names the known ones);
 * - screens that are no v2 screens yet, such as the Files main listing (`packages/filesv2/src/frontend/Browser.tsx`),
 *   parked behind the "Files only S3" plan.
 *
 * Known buttons stay in a baseline with one file per package, `<file> | <count>`; the counts only go down.
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { parseSource } from "./files";
import type { Finding, Rule } from "./rule";
import { v2Screens } from "./v2-native-form-controls";

const BASELINE = "scripts/checks/v2-windowed-lists.baseline";
const packageOf = (file: string) => file.split("/")[1]!;
/** A name for one more page of rows. */
const PAGING_STEP = /^(?:on)?(?:load|show|fetch)(?:More|Older|Next)(?:Page)?$/i;
const BUTTONS = new Set(["Button", "button"]);

const tagName = (node: ts.JsxOpeningElement | ts.JsxSelfClosingElement) => (ts.isIdentifier(node.tagName) ? node.tagName.text : undefined);

/** Whether `node` reads a paging step by name: `loadMore()`, `pages.loadMore`, `t().loadMore`, `props.onLoadMore`. */
const namesPagingStep = (node: ts.Node): boolean => {
  if (ts.isIdentifier(node) && PAGING_STEP.test(node.text)) return true;
  if (ts.isPropertyAccessExpression(node) && PAGING_STEP.test(node.name.text)) return true;
  return ts.forEachChild(node, namesPagingStep) ?? false;
};

/** One finding per button that adds a page of rows to a list that draws them all. */
export const windowedListFindings = (file: string, source: string): Finding[] => {
  const { sourceFile, findings } = parseSource(file, source);
  if (findings.length) return findings;
  const found: Finding[] = [];
  const visit = (node: ts.Node) => {
    const opening = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : undefined;
    const name = opening && tagName(opening);
    if (opening && name && BUTTONS.has(name)) {
      const parts: ts.Node[] = [...opening.attributes.properties, ...(ts.isJsxElement(node) ? node.children : [])];
      if (parts.some(namesPagingStep)) {
        found.push({
          file,
          line: sourceFile.getLineAndCharacterOfPosition(opening.getStart(sourceFile)).line + 1,
          message:
            "a button loads more rows into a list that keeps them all: draw the list with VirtualList or Table virtual and pass the query as paging, which loads the next page before the end (#5064; docs: /ui/topics/lists-and-tables#virtuallist)",
        });
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
};

export const collectWindowedListFindings = (workspaceRoot: string): Map<string, Finding[]> => {
  const byFile = new Map<string, Finding[]>();
  for (const { file, source } of v2Screens(workspaceRoot)) {
    const findings = windowedListFindings(file, source);
    if (findings.length) byFile.set(file, findings);
  }
  return byFile;
};

const BASELINE_HEADER = [
  "# v2 screens whose lists grow by a load-more button instead of drawing only the rows in view (#5064): <file> | <count>.",
  "# Every package has its own list. The lists only shrink; the rule never raises counts or adds entries.",
  "# `bun scripts/check.ts v2-windowed-lists --fix` lowers or removes entries whose findings are gone.",
];
export const formatBaseline = (counts: ReadonlyMap<string, number>, notes: readonly string[] = []): string =>
  `${[...BASELINE_HEADER, ...notes, ...[...counts].map(([file, count]) => `${file} | ${count}`).sort()].join("\n")}\n`;

/** The counts by file, and each package's own comment lines below the header (a reason the package states). */
const readBaseline = (directory: string): { counts: Map<string, number>; notes: Map<string, string[]> } => {
  const counts = new Map<string, number>();
  const notes = new Map<string, string[]>();
  if (!existsSync(directory)) return { counts, notes };
  for (const name of readdirSync(directory).sort()) {
    for (const line of readFileSync(join(directory, name), "utf8").split("\n")) {
      if (!line.trim()) continue;
      if (line.startsWith("#")) {
        if (!BASELINE_HEADER.includes(line)) notes.set(name, [...(notes.get(name) ?? []), line]);
        continue;
      }
      const match = /^(.+) \| ([1-9]\d*)$/.exec(line);
      if (!match || packageOf(match[1]!) !== name) throw new Error(`Invalid v2-windowed-lists baseline entry in ${name}: ${line}`);
      counts.set(match[1]!, Number(match[2]));
    }
  }
  return { counts, notes };
};

export const rule: Rule = {
  name: "v2-windowed-lists",
  description: "v2 lists that page draw only the rows in view and load the next page before their end, never by a load-more button",
  run: async ({ workspaceRoot, fix }) => {
    const directory = join(workspaceRoot, BASELINE);
    let baseline: ReturnType<typeof readBaseline>;
    try {
      baseline = readBaseline(directory);
    } catch (error) {
      return [{ file: BASELINE, message: error instanceof Error ? error.message : String(error) }];
    }
    const { counts, notes } = baseline;
    const byFile = collectWindowedListFindings(workspaceRoot);
    const failures: Finding[] = [];
    for (const [file, findings] of byFile) if (findings.length > (counts.get(file) ?? 0)) failures.push(...findings);
    const lowered = new Set<string>();
    for (const [file, count] of counts) {
      const actual = byFile.get(file)?.length ?? 0;
      if (actual >= count) continue;
      if (fix) {
        if (actual === 0) counts.delete(file);
        else counts.set(file, actual);
        lowered.add(packageOf(file));
      } else {
        failures.push({
          file: `${BASELINE}/${packageOf(file)}`,
          message: `${file} has ${actual} finding(s), below its baseline of ${count}; lower the entry (bun scripts/check.ts v2-windowed-lists --fix).`,
        });
      }
    }
    for (const name of lowered) {
      const left = new Map([...counts].filter(([file]) => packageOf(file) === name));
      const kept = notes.get(name) ?? [];
      if (left.size || kept.length) writeFileSync(join(directory, name), formatBaseline(left, kept));
      else rmSync(join(directory, name));
    }
    return failures;
  },
};
