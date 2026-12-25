/**
 * No row of a long list asks the row beside it with `:has(+ …)` or `:has(~ …)`.
 * A virtual list or table adds and removes rows at every step of a scroll, and the browser asks such a rule again each
 * time: three of them made a long list scroll a quarter slower, and only the nightly run measures time (#6715). Draw the
 * change from the row that carries the state (a marked row covers the line above it, `--k2-row-cover` in v2.css), or
 * leave the rows of long lists out: `.k2-row-detail-item:not([data-virtual-index])`,
 * `tr:not([data-virtual-index], .k2-virtual-gap)`. See packages/ui/scripts/v2-row-neighbour-has.ts.
 */
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { rowNeighbourHas } from "../../packages/ui/scripts/v2-row-neighbour-has";
import { cssSelectors } from "./css-has-scope";
import { listPackageFiles } from "./files";
import type { Rule } from "./rule";

export const rule: Rule = {
  name: "v2-row-neighbour-has",
  description: "No row of a virtual list or table asks the row beside it with :has(+ …), which slows every step of a scroll",
  run: async ({ workspaceRoot }) =>
    listPackageFiles(workspaceRoot, /\.css$/).flatMap((file) =>
      cssSelectors(readFileSync(file, "utf8")).flatMap(({ selector, line }) =>
        rowNeighbourHas(selector, file.endsWith("/src/v2/v2.css")).map((argument) => ({
          file: relative(workspaceRoot, file),
          line,
          message: `:has(${argument}) makes the rows of a long list ask the rows beside them, again at every step of a scroll. Draw it from the row that carries the state, as the marked row covers the line above it (--k2-row-cover in packages/ui/src/v2/v2.css), or leave these rows out with :not([data-virtual-index]), for a tr with :not([data-virtual-index], .k2-virtual-gap).`,
        })),
      ),
    ),
};
