import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./v2-pure-parts";

const findings = async (files: Record<string, string>) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-v2-pure-parts-"));
  try {
    for (const [name, content] of Object.entries(files)) {
      const path = join(root, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content);
    }
    const found = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    return found.map((finding) => `${relative(root, finding.file ?? "")}:${finding.line}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("a v2 module that writes onto its own part at its top is found; one pure expression is not", async () => {
  expect(
    await findings({
      "packages/ui/src/v2/pane.tsx": [
        "export const Pane = () => null;",
        "Pane.Split = () => null;",
        "function Bar() { return null; }",
        'Bar["End"] = () => null;',
        "Object.assign(Bar, { Start: () => null });",
      ].join("\n"),
      "packages/ui/src/v2/cells.tsx": [
        "const CellsRow = () => null;",
        "export const Cells = /* @__PURE__ */ Object.assign(CellsRow, { Cell: () => null });",
        // a write inside a function runs when it is called, not when the module loads
        "export const reset = () => { CellsRow.displayName = 'Cells'; };",
        // a global the module does not declare is no part of it
        "globalThis.k2 = true;",
      ].join("\n"),
      // v1 and tests stay outside
      "packages/ui/src/actions/Tabs.tsx": "export const Tabs = () => null;\nTabs.Item = () => null;\n",
      "packages/ui/src/v2/pane.test.tsx": "const Fake = () => null;\nFake.Split = () => null;\n",
    }),
  ).toEqual(["packages/ui/src/v2/pane.tsx:2", "packages/ui/src/v2/pane.tsx:4", "packages/ui/src/v2/pane.tsx:5"]);
});
