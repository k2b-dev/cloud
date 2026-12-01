import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rawFormControls, rule } from "./v2-native-form-controls";

test("finds raw textareas and selects, not inputs or v2 controls", () => {
  const source = ["<textarea value={x} />", "<Input multiline />", '<select value="a">', "<SelectMenu />", "<input />"].join("\n");
  expect(rawFormControls(source)).toEqual([
    { line: 1, tag: "textarea" },
    { line: 3, tag: "select" },
  ]);
});

test("reports v2 screens of applications only: by their v2 import or v2 folder; not tests, harnesses or @k2b/ui", async () => {
  const root = await mkdtemp(join(tmpdir(), "v2-native-form-controls-"));
  const app = join(root, "packages/notes/src/frontend");
  await mkdir(join(app, "v2"), { recursive: true });
  await mkdir(join(root, "packages/ui/src/v2"), { recursive: true });
  await writeFile(join(app, "Screen.tsx"), 'import { Pane } from "@k2b/ui/v2";\n<textarea />\n');
  await writeFile(join(app, "v2", "part.tsx"), "<select />\n");
  await writeFile(join(app, "Old.tsx"), 'import { Button } from "@k2b/ui";\n<textarea />\n');
  await writeFile(join(app, "Screen.test.tsx"), 'import { Pane } from "@k2b/ui/v2";\n<textarea />\n');
  await writeFile(join(app, "v2", "Screen.browser-harness.tsx"), "<textarea />\n");
  await writeFile(join(root, "packages/ui/src/v2/controls.tsx"), "<textarea />\n");
  try {
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    expect(findings.map((finding) => [finding.file, finding.line]).sort()).toEqual([
      ["packages/notes/src/frontend/Screen.tsx", 2],
      ["packages/notes/src/frontend/v2/part.tsx", 1],
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
