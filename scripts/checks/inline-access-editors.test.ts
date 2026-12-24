import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { allowed, checkSource, rule } from "./inline-access-editors";

const editor = (props: string) =>
  `import { PermissionEditor } from "@k2b/cloud/access/ui";\nexport const Share = () => (\n  <PermissionEditor initialEntries={[]} ${props} />\n);\n`;

test("an app's editable inline PermissionEditor is a finding on its line", () => {
  for (const props of ["", "canEdit", "canEdit={true}", "canEdit={!saving()}"]) {
    const findings = checkSource("apps/cloud/services/notes/src/frontend/Share.tsx", editor(props));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ file: "apps/cloud/services/notes/src/frontend/Share.tsx", line: 3 });
    expect(findings[0]!.message).toContain("openAccessDialog");
  }
});

test("a read-only list may stay inline", () => {
  expect(checkSource("apps/cloud/services/notes/src/frontend/Share.tsx", editor("canEdit={false}"))).toEqual([]);
});

test("the shared access package, tests, browser harnesses and the documented audience picker may render it", () => {
  for (const file of [
    "packages/cloud/src/access/AccessDialog.tsx",
    "apps/cloud/services/notes/src/frontend/Share.behavior.test.tsx",
    "apps/cloud/services/notes/src/frontend/Share.browser-harness.tsx",
    ...allowed,
  ])
    expect(checkSource(file, editor(""))).toEqual([]);
});

test("every allowed audience picker is a file of the repository, so a rename cannot leave a stale exception", () => {
  const root = resolve(import.meta.dir, "../..");
  for (const file of allowed) expect({ file, exists: existsSync(resolve(root, file)) }).toEqual({ file, exists: true });
});

test("the summary and the dialog are not findings", () => {
  const source = `import { AccessSummary, openAccessDialog } from "@k2b/cloud/access/ui";\nexport const Share = () => <AccessSummary entries={[]} />;\n`;
  expect(checkSource("apps/cloud/services/notes/src/frontend/Share.tsx", source)).toEqual([]);
});

test("the repository has no other editable inline access editor", async () => {
  expect(await rule.run({ workspaceRoot: resolve(import.meta.dir, "../.."), fix: false, flags: new Set() })).toEqual([]);
});
