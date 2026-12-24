import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rawFormControls, rule, v1FormControls, v2Screens } from "./v2-native-form-controls";

test("finds raw textareas and selects, not inputs or v2 controls", () => {
  const source = ["<textarea value={x} />", "<Input multiline />", '<select value="a">', "<SelectMenu />", "<input />"].join("\n");
  expect(rawFormControls(source)).toEqual([
    { line: 1, tag: "textarea" },
    { line: 3, tag: "select" },
  ]);
});

test("finds v1 controls from @k2b/ui and v1 parts whose Cloud area has a v2 entry with the same name", () => {
  const parts = new Map([["ai", new Set(["AiModelField"])]]);
  const source = [
    'import { Button, RichSelect, type SelectOption, TextInput as Text } from "@k2b/ui";',
    'import type { Select } from "@k2b/ui";',
    'import { AiModelField, aiModelClassLabel } from "@k2b/cloud/ai/ui";',
    'import { AiModelField as Field } from "@k2b/cloud/ai/v2";',
    'import { AccessSummary } from "@k2b/cloud/access/ui";',
  ].join("\n");
  expect(v1FormControls(source, parts).map(({ line, message }) => [line, message.split(" in ")[0]])).toEqual([
    [1, "v1 RichSelect from @k2b/ui"],
    [1, "v1 TextInput from @k2b/ui"],
    [3, "v1 AiModelField from @k2b/cloud/ai/ui"],
  ]);
});

test("reports v2 screens of applications only (a v2 value import, also through a barrel; not a type), beyond their baseline; not tests, harnesses, @k2b/ui or @k2b/editor", async () => {
  const root = await mkdtemp(join(tmpdir(), "v2-native-form-controls-"));
  const app = join(root, "apps/cloud/services/notes/src/frontend");
  await mkdir(join(app, "v2"), { recursive: true });
  await mkdir(join(root, "packages/ui/src/v2"), { recursive: true });
  await mkdir(join(root, "packages/editor/src"), { recursive: true });
  await mkdir(join(root, "packages/cloud/src/ai"), { recursive: true });
  await mkdir(join(root, "scripts/checks"), { recursive: true });
  await writeFile(
    join(root, "packages/cloud/package.json"),
    JSON.stringify({ exports: { "./ai/ui": "./src/ai/ui.tsx", "./ai/v2": "./src/ai/v2.ts" } }),
  );
  await writeFile(join(root, "packages/cloud/src/ai/v2.ts"), 'export { AiModelFieldV2 as AiModelField } from "./model-field-v2";\n');
  await writeFile(join(app, "Screen.tsx"), 'import { Pane } from "@k2b/ui/v2";\n<textarea />\n');
  await writeFile(join(app, "v2", "part.tsx"), '\nimport { AiModelField } from "@k2b/cloud/ai/ui";\n');
  await writeFile(join(app, "v2", "known.tsx"), 'import { TextInput } from "@k2b/ui";\n');
  await writeFile(join(app, "v2", "gone.tsx"), 'import { Input } from "@k2b/ui/v2";\n');
  await writeFile(join(app, "Old.tsx"), 'import { TextInput } from "@k2b/ui";\n<textarea />\n');
  // A type from v2 does not make a v1 screen a v2 screen (the composer that names v2's `MenuEntry` type).
  await writeFile(join(app, "Typed.tsx"), 'import type { MenuEntry } from "@k2b/ui/v2";\nimport { TextInput } from "@k2b/ui";\n');
  await writeFile(join(app, "Named.tsx"), 'import { type MenuEntry } from "@k2b/ui/v2";\nimport { Select } from "@k2b/ui";\n');
  // v2 through a local barrel one level deep does.
  await writeFile(join(app, "ui.ts"), 'export { Pane, Select } from "@k2b/ui/v2";\n');
  await writeFile(join(app, "Barrel.tsx"), 'import { Pane } from "./ui";\nimport { TextInput } from "@k2b/ui";\n');
  await writeFile(join(app, "Screen.test.tsx"), 'import { Pane } from "@k2b/ui/v2";\n<textarea />\n');
  await writeFile(join(app, "v2", "Screen.browser-harness.tsx"), "<textarea />\n");
  await writeFile(join(root, "packages/ui/src/v2/controls.tsx"), "<textarea />\n");
  await writeFile(join(root, "packages/editor/src/field.tsx"), 'import { Prose } from "@k2b/ui/v2";\n<textarea />\n');
  const baseline = join(root, "scripts/checks/v2-native-form-controls.baseline");
  await writeFile(
    baseline,
    "apps/cloud/services/notes/src/frontend/v2/known.tsx | 1\napps/cloud/services/notes/src/frontend/v2/gone.tsx | 1\n",
  );
  try {
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    expect(findings.map((finding) => [finding.file, finding.line]).sort()).toEqual([
      ["apps/cloud/services/notes/src/frontend/Barrel.tsx", 2],
      ["apps/cloud/services/notes/src/frontend/Screen.tsx", 2],
      ["apps/cloud/services/notes/src/frontend/v2/part.tsx", 2],
      ["scripts/checks/v2-native-form-controls.baseline", undefined],
    ]);
    // the editor library's field is still a v2 screen for the other v2 rules, only its controls are left out here
    expect(v2Screens(root).some((screen) => screen.file === "packages/editor/src/field.tsx")).toBe(true);
    await rule.run({ workspaceRoot: root, fix: true, flags: new Set() });
    expect(await readFile(baseline, "utf8")).toContain("apps/cloud/services/notes/src/frontend/v2/known.tsx | 1\n");
    expect(await readFile(baseline, "utf8")).not.toContain("gone.tsx");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
