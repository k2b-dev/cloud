import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rule } from "./v2-row-neighbour-has";

/** The lines of a sheet with one selector per line that the rule refuses. */
const refused = async (selectors: string[]) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-v2-row-neighbour-has-"));
  try {
    await mkdir(join(root, "packages/ui/src/v2"), { recursive: true });
    await writeFile(join(root, "package.json"), JSON.stringify({ workspaces: ["packages/*"] }));
    await writeFile(join(root, "packages/ui/package.json"), JSON.stringify({ name: "@k2b/ui" }));
    await writeFile(join(root, "packages/ui/src/v2/v2.css"), selectors.map((selector) => `${selector} { color: red; }`).join("\n"));
    const found = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    return [...new Set(found.map((finding) => selectors[finding.line! - 1]!))];
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("the rules that made long lists and tables slow are refused (#6715)", async () => {
  const old = [
    ".k2-ui .k2-row-detail-item:has(+ .k2-row:is([data-current], [data-selected]))",
    ".k2-ui .k2-row-detail-item:has(+ .k2-virtual-item > .k2-row:is([data-current], [data-selected]))",
    ".k2-ui .k2-virtual-item:has(+ .k2-virtual-item > .k2-row:is([data-current], [data-selected])) > .k2-row",
    ".k2-ui .k2-table > tbody > tr:has(+ tr:is([aria-current], [data-selected]))",
    ".k2-ui .k2-ws[data-k2-touch] .k2-virtual-item:has(+ .k2-virtual-item > .k2-row[data-touch-press]) > .k2-row",
    ".k2-ui .k2-table[data-select-row] > tbody > tr:has(+ tr[data-touch-press])",
    // the spacers of a long table are asked too, which costs as much as its rows
    ".k2-ui .k2-table > tbody > tr:not([data-virtual-index]):has(+ tr[data-selected])",
  ];
  expect(await refused(old)).toEqual(old);
});

test("other ways to write the same question are refused", async () => {
  const same = [
    ".k2-virtual-item:has(~ .k2-virtual-item)",
    ".k2-virtual-item:not(:has(+ .k2-virtual-item))",
    ":is(.k2-virtual-item, .a):has(+ .b)",
    ":is(.k2-virtual > .k2-virtual-item:has(+ .b)) > .c",
    ".k2-virtual:has(> .k2-virtual-item + .k2-virtual-item > .k2-row[data-selected])",
    "[data-virtual-key]:has(+ .b)",
    "[data-last]:has(+ .b)",
    ".a > :has(+ .b)",
  ];
  expect(await refused(same)).toEqual(same);
});

test("rows that stay, other parts and questions about a row's own content pass", async () => {
  expect(
    await refused([
      ".k2-row:has(+ .k2-row:is([data-current], [data-selected]))",
      ".k2-list[data-tree-lines] > .k2-row:has(+ .k2-row[data-level='2'])",
      ".k2-row-detail-item:not([data-virtual-index]):has(+ .k2-row[data-selected])",
      ".k2-table > tbody > tr:not([data-virtual-index], .k2-virtual-gap):has(+ tr[data-selected])",
      ".k2-virtual-item:has(> .k2-row[data-selected]) + .k2-virtual-item > .k2-row[data-selected]",
      ".k2-virtual-item + .k2-virtual-item > .k2-row",
      ".k2-slot:has(+ .k2-scroll > .k2-table-scroll) > .k2-bar",
      '[data-slot="head"]:has(+ .k2-scroll) > .k2-bar',
      ":is(.a, .b):has(+ .c)",
    ]),
  ).toEqual([]);
});
