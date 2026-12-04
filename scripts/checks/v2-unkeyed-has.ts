/**
 * The shipped v2.css (v2.css with every relation also through an island wrapper, then chart.css: V2_SHEET_SOURCES)
 * adds no `:has()` argument that WebKit cannot key, in a rule or an `@scope` prelude.
 * WebKit asks such an argument again for every element any page inserts or removes, and the anchors it reaches restyle;
 * these arguments cost half of the sheet's style time when a page inserts nodes (#4860, #5652). Name a class, id,
 * attribute or tag in the subject itself, outside `:is()`, `:where()` and `:not()`: split `> :is(.a, .b)` into
 * `> .a, > .b` inside the `:has()`. See packages/ui/scripts/v2-unkeyed-has.ts.
 *
 * Known arguments stay in the baseline, one line per argument as built, with an optional reason after ` # `; the
 * counts only go down.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { transparentIslands, V2_SHEET_SOURCES } from "../../packages/ui/scripts/v2-island-css";
import { v2Parts } from "../../packages/ui/scripts/v2-parts";
import { selectorNodes, unkeyedHas } from "../../packages/ui/scripts/v2-unkeyed-has";
import type { Finding, Rule } from "./rule";

const BASELINE = "scripts/checks/v2-unkeyed-has.baseline";

export type Entry = { key: string; reason: string };
export const readBaseline = (path: string): Entry[] =>
  existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter((line) => line.trim() && !line.startsWith("#"))
        .map((line) => {
          const at = line.indexOf(" # ");
          return at < 0 ? { key: line.trim(), reason: "" } : { key: line.slice(0, at).trim(), reason: line.slice(at + 3).trim() };
        })
    : [];

const HEADER = [
  "# Known :has() arguments of the shipped v2.css that WebKit cannot key: one line per argument as built, an optional",
  "# reason after ` # `. Counts only go down; `bun scripts/check.ts v2-unkeyed-has --fix` removes lines whose argument",
  "# is gone. A new one names a class, id, attribute or tag in its subject, or gets a line here with its reason.",
];
export const formatBaseline = (entries: readonly Entry[]): string =>
  `${[...HEADER, ...entries.map((entry) => (entry.reason ? `${entry.key} # ${entry.reason}` : entry.key)).sort()].join("\n")}\n`;

export const rule: Rule = {
  name: "v2-unkeyed-has",
  description:
    "The shipped v2.css adds no :has() argument whose subject names no class, id, attribute or tag (WebKit asks it on every insert)",
  run: async ({ workspaceRoot, fix }) => {
    const ui = join(workspaceRoot, "packages/ui");
    const parts = v2Parts(join(ui, "src/v2"));
    const baselinePath = join(workspaceRoot, BASELINE);
    const remaining = readBaseline(baselinePath);
    const kept: Entry[] = [];
    const failures: Finding[] = [];
    for (const { path, islands } of V2_SHEET_SOURCES) {
      const source = join(ui, path);
      if (!existsSync(source)) continue;
      const css = readFileSync(source, "utf8");
      const lines = selectorNodes(css).map((node) => node.source?.start?.line ?? 0);
      for (const found of unkeyedHas(islands ? transparentIslands(css, parts) : css, lines)) {
        const at = remaining.findIndex((entry) => entry.key === found.key);
        if (at >= 0) kept.push(...remaining.splice(at, 1));
        else
          failures.push({
            file: source,
            line: found.line,
            message: `WebKit cannot key :has(${found.key}) in "${found.selector.slice(0, 160)}": name a class, id, attribute or tag in its subject (split an :is() into arguments of the :has()), or add the argument with its reason to ${BASELINE}.`,
          });
      }
    }
    if (remaining.length > 0 && fix) writeFileSync(baselinePath, formatBaseline(kept));
    else
      for (const entry of remaining)
        failures.push({
          file: baselinePath,
          message: `Fixed: remove “${entry.key}” from the baseline (bun scripts/check.ts v2-unkeyed-has --fix).`,
        });
    return failures;
  },
};
