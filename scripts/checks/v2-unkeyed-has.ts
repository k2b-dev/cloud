/**
 * The shipped v2.css (v2.css with every relation also through an island wrapper, then segmented-tokens.css and chart.css: V2_SHEET_SOURCES)
 * adds no `:has()` argument that WebKit cannot key, in a rule or an `@scope` prelude.
 * WebKit asks such an argument again for every element any page inserts or removes, and the anchors it reaches restyle;
 * these arguments cost half of the sheet's style time when a page inserts nodes (#4860, #5652). Name a class, id,
 * attribute or tag in the subject itself, outside `:is()`, `:where()` and `:not()`: split `> :is(.a, .b)` into
 * `> .a, > .b` inside the `:has()`. As written, it also adds no argument that looks at a following sibling and asks a
 * place (`:has(+ .a:not(:last-child))`), which WebKit asks again whenever any element gets children (#5652). See
 * packages/ui/scripts/v2-unkeyed-has.ts.
 *
 * Known arguments stay in the baseline, one line per argument as built, with an optional reason after ` # `; the
 * counts only go down.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { transparentIslands, V2_SHEET_SOURCES } from "../../packages/ui/scripts/v2-island-css";
import { v2Parts } from "../../packages/ui/scripts/v2-parts";
import { placedSibling, selectorNodes, type UnkeyedHas, unkeyedHas } from "../../packages/ui/scripts/v2-unkeyed-has";
import type { Finding, Rule } from "./rule";

const BASELINE = "scripts/checks/v2-unkeyed-has.baseline";

export type Entry = { key: string; reason: string };
// an argument as a JSON string, so a `#` or a quote inside it stays part of it, then an optional ` # reason`
const LINE = /^("(?:[^"\\]|\\.)*")(?:\s+#\s+(.*))?$/;
/** The entries of the baseline; throws on a line that is no JSON string with an optional reason. */
export const readBaseline = (path: string): Entry[] =>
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
  "# Known :has() arguments of the shipped v2.css that WebKit cannot key, as built, or that ask a sibling's place, as",
  "# written: one line per argument as a JSON string, an optional reason after ` # `. Counts only go down;",
  "# `bun scripts/check.ts v2-unkeyed-has --fix` removes lines whose argument is gone. A new one names a class, id,",
  "# attribute or tag in its subject, asks its anchor's own place, or gets a line here with its reason.",
];
export const formatBaseline = (entries: readonly Entry[]): string =>
  `${[...HEADER, ...entries.map(({ key, reason }) => `${JSON.stringify(key)}${reason ? ` # ${reason}` : ""}`).sort()].join("\n")}\n`;

export const rule: Rule = {
  name: "v2-unkeyed-has",
  description:
    "The shipped v2.css adds no :has() argument whose subject names no class, id, attribute or tag, or that asks a sibling's place (WebKit asks it on every insert)",
  run: async ({ workspaceRoot, fix }) => {
    const ui = join(workspaceRoot, "packages/ui");
    const parts = v2Parts(join(ui, "src/v2"));
    const baselinePath = join(workspaceRoot, BASELINE);
    let remaining: Entry[];
    try {
      remaining = readBaseline(baselinePath);
    } catch (error) {
      return [{ file: baselinePath, message: error instanceof Error ? error.message : String(error) }];
    }
    const kept: Entry[] = [];
    const failures: Finding[] = [];
    // a sheet this could not read in full may still use every line of the baseline
    let unread = false;
    for (const { path, islands } of V2_SHEET_SOURCES) {
      const source = join(ui, path);
      if (!existsSync(source)) continue;
      const css = readFileSync(source, "utf8");
      let results: (UnkeyedHas & { placed?: true })[];
      try {
        results = [
          ...unkeyedHas(
            islands ? transparentIslands(css, parts) : css,
            selectorNodes(css).map((node) => node.source?.start?.line ?? 0),
          ),
          // as written: the island transform's own `:where(:first-child)` copies do not count
          ...unkeyedHas(css, undefined, placedSibling)
            .filter((found) => !found.escaped)
            .map((found) => ({ ...found, placed: true as const })),
        ];
      } catch (error) {
        unread = true;
        failures.push({ file: source, message: `cannot read the sheet: ${error instanceof Error ? error.message : String(error)}` });
        continue;
      }
      for (const found of results) {
        if (found.escaped) {
          unread = true;
          failures.push({
            file: source,
            line: found.line,
            message: `"${found.selector.slice(0, 160)}" has an escape this rule does not decode: write it without one.`,
          });
          continue;
        }
        const at = remaining.findIndex((entry) => entry.key === found.key);
        if (at >= 0) kept.push(...remaining.splice(at, 1));
        else
          failures.push({
            file: source,
            line: found.line,
            message: found.placed
              ? `WebKit asks :has(${found.key}) in "${found.selector.slice(0, 160)}" again whenever any element gets children: ask the anchor's own place instead of a sibling's (:not(:nth-last-child(1 of .x)) for :has(+ .y:not(:last-child))), or add the argument with its reason to ${BASELINE}.`
              : `WebKit cannot key :has(${found.key}) in "${found.selector.slice(0, 160)}": name a class, id, attribute or tag in its subject (split an :is() into arguments of the :has()), or add the argument with its reason to ${BASELINE}.`,
          });
      }
    }
    if (unread) {
      if (fix) failures.push({ file: baselinePath, message: "--fix wrote nothing: a sheet above could not be read in full." });
    } else if (remaining.length > 0 && fix) writeFileSync(baselinePath, formatBaseline(kept));
    else
      for (const entry of remaining)
        failures.push({
          file: baselinePath,
          message: `Fixed: remove “${entry.key}” from the baseline (bun scripts/check.ts v2-unkeyed-has --fix).`,
        });
    return failures;
  },
};
