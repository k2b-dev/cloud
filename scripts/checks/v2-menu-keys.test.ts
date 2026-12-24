import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./v2-menu-keys";

test("reports a key combination written as text in a v2 menu entry, and allows menuKeys, words and other files", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-v2-menu-keys-rule-"));
  try {
    const files = {
      "package.json": JSON.stringify({ workspaces: { packages: ["apps/cloud/services/demo"] } }),
      "apps/cloud/services/demo/src/menu.tsx": [
        'import { menuKeys } from "@k2b/ui/v2";',
        "export const items = [",
        '  { label: "New tab", keys: "shift+mod+enter" },',
        '  { label: "Duplicate", keys: menuKeys("mod+d") },',
        '  { label: "Rename", keys: "F2" },',
        "  { label: 'Bold', keys: 'mod+b' },",
        "];",
        'export const props = { keys: "mod+k" };',
      ].join("\n"),
      "apps/cloud/services/demo/src/toolbar.tsx": 'export const tools = [{ label: "Bold", keys: "mod+b" }];',
      "apps/cloud/services/demo/src/menu.test.tsx": 'import "@k2b/ui/v2";\nexport const items = [{ keys: "mod+b" }];',
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    expect(findings.map((finding) => `${relative(root, finding.file ?? "")}:${finding.line}`)).toEqual([
      "apps/cloud/services/demo/src/menu.tsx:3",
      "apps/cloud/services/demo/src/menu.tsx:6",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
