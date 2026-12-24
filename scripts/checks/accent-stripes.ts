import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { packageDir, packageIds } from "../workspace";
import { isTestFile, listFiles } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * UI-31, no accent stripe (maintainer, 29.11.: a thick coloured line at the start of a box reads as "KI-Smell"): a box is set
 * off by its tint, a dot or a symbol, never by a rule of 2 px or more at its start. Found are a start border
 * (`border-left`, `border-inline-start`, their widths) of 2 px or more, an inset shadow that draws one
 * (`inset 3px 0 0 …`), and the Tailwind utilities `border-l-2`…`border-l-8` and `border-s-*`.
 *
 * A quote keeps its rule, the typographic sign of quoted words: thin and neutral, exactly 2 px, where the selector
 * names it (`blockquote`, `quote`). Any other exception names its reason in a comment on its line or the line above:
 * `accent-stripes: allow <reason>` (a text cursor, a marker on a time line, a format another program reads).
 */
const allowMarker = /accent-stripes:\s*allow\s+\S/;
const quote = /blockquote|quote/i;
const startBorder = /^(?:border-left|border-inline-start)(?:-width)?$/i;

const lineOf = (source: string, index: number) => source.slice(0, index).split("\n").length;

const allowedAt = (original: string, index: number): boolean => {
  const lines = original.slice(0, index).split("\n");
  const rest = original.slice(index).split("\n")[0] ?? "";
  return [lines.at(-1) ?? "", lines.at(-2) ?? "", rest].some((line) => allowMarker.test(line));
};

/** The width in px a start border or an inset stripe draws, or null when it draws none of 2 px or more. */
const stripeWidth = (property: string, value: string): number | null => {
  if (startBorder.test(property)) {
    const width = /(?:^|\s)(\d+(?:\.\d+)?)px\b/.exec(value);
    return width && Number(width[1]) >= 2 ? Number(width[1]) : null;
  }
  if (/^(?:-webkit-)?box-shadow$/i.test(property) || property.startsWith("--")) {
    const inset = /\binset\s+(\d+(?:\.\d+)?)px\s+0(?:px)?\s+0(?:px)?\b/i.exec(value);
    return inset && Number(inset[1]) >= 2 ? Number(inset[1]) : null;
  }
  return null;
};

const utility = /(?<![\w-])(?:[\w-]+:)*!?border-[ls]-([2-8])(?![\w-])/g;

const checkCss = (original: string, report: (index: number, detail: string) => void) => {
  const source = original.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));
  for (const declaration of source.matchAll(/(?<=[{;]\s*)(@apply\s+|[\w-]+\s*:\s*)([^;{}]*)/g)) {
    const head = declaration[1] ?? "";
    const value = declaration[2] ?? "";
    const at = declaration.index ?? 0;
    if (allowedAt(original, at)) continue;
    const open = source.lastIndexOf("{", at);
    const selector = source
      .slice(Math.max(source.lastIndexOf("}", open), source.lastIndexOf(";", open), source.lastIndexOf("{", open - 1)) + 1, open)
      .trim()
      .replace(/\s+/g, " ");
    if (head.startsWith("@apply")) {
      for (const match of value.matchAll(utility)) {
        const width = Number(match[1]);
        if (quote.test(selector) && width === 2) continue;
        report(at, `${selector} applies ${match[0]}`);
      }
      continue;
    }
    const property = head.replace(/\s*:\s*$/, "");
    const width = stripeWidth(property, value);
    if (width === null || (quote.test(selector) && width === 2 && !property.startsWith("--"))) continue;
    report(at, `${selector} sets ${property}: ${value.trim()}`);
  }
};

const checkSource = (original: string, report: (index: number, detail: string) => void) => {
  for (const match of original.matchAll(utility)) {
    const at = match.index ?? 0;
    if (allowedAt(original, at)) continue;
    report(at, `a class list uses ${match[0]}`);
  }
};

export const accentStripesIn = (file: string, source: string): { line: number; message: string }[] => {
  const hits: { line: number; message: string }[] = [];
  const report = (index: number, detail: string) =>
    hits.push({
      line: lineOf(source, index),
      message: `${detail}: an accent stripe at the start of a box; set it off by its tint, a dot or a symbol (a quote keeps a 2 px neutral rule)`,
    });
  if (file.endsWith(".css")) checkCss(source, report);
  else checkSource(source, report);
  return hits;
};

export const rule: Rule = {
  name: "accent-stripes",
  description: "No coloured stripe of 2 px or more at the start of a box; a quote keeps a 2 px neutral rule",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const id of packageIds(workspaceRoot)) {
      for (const path of listFiles(join(workspaceRoot, packageDir(id), "src"), /\.(?:css|tsx)$/)) {
        if (isTestFile(path) || /(?:^|[./-])(?:browser-(?:harness|suite|fixture)|fixtures?)(?:[./-]|$)/.test(path)) continue;
        for (const hit of accentStripesIn(path, readFileSync(path, "utf8")))
          findings.push({ file: relative(workspaceRoot, path), line: hit.line, message: hit.message });
      }
    }
    return findings;
  },
};
