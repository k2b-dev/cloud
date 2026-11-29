import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { workspaceRoot } from "../workspace";
import { collectRawBeforeUnload, rule } from "./raw-beforeunload";

const workspace = async (files: Record<string, string>) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-raw-beforeunload-"));
  await writeFile(join(root, "package.json"), JSON.stringify({ workspaces: { packages: ["packages/app", "packages/ssr"] } }));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
};

test("a raw beforeunload listener in shipped code is named; the leave guard itself and tests are not", async () => {
  const root = await workspace({
    "packages/app/src/Form.tsx": 'window.addEventListener("beforeunload", guard);',
    "packages/app/src/Legacy.tsx": "window.onbeforeunload = () => (dirty() ? '' : null);",
    "packages/app/src/Editor.ts": "view.dom.ownerDocument.defaultView?.addEventListener('beforeunload', guard);",
    "packages/app/src/Guarded.tsx": "protectUnsavedInput({ dirty, confirm });",
    "packages/app/src/Form.behavior.test.tsx":
      'window.dispatchEvent(new Event("beforeunload"));\nwindow.addEventListener("beforeunload", spy);',
    "packages/ssr/src/nav-unsaved.ts": 'window.addEventListener("beforeunload", unload);',
  });
  try {
    expect(collectRawBeforeUnload(root)).toEqual([
      "packages/app/src/Editor.ts",
      "packages/app/src/Form.tsx",
      "packages/app/src/Legacy.tsx",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the baseline only shrinks: a new file fails, a moved file asks for its entry to go, and --fix removes it", async () => {
  const root = await workspace({
    "packages/app/src/Old.tsx": 'window.addEventListener("beforeunload", guard);',
    "packages/app/src/New.tsx": 'window.addEventListener("beforeunload", guard);',
    "scripts/checks/raw-beforeunload.baseline": "# header\npackages/app/src/Moved.tsx\npackages/app/src/Old.tsx\n",
  });
  try {
    const messages = (await rule.run({ workspaceRoot: root, fix: false, flags: new Set() })).map((finding) => finding.message);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain("protectUnsavedInput");
    expect(messages[1]).toContain("packages/app/src/Moved.tsx no longer listens to beforeunload");
    await rule.run({ workspaceRoot: root, fix: true, flags: new Set() });
    expect(await readFile(join(root, "scripts/checks/raw-beforeunload.baseline"), "utf8")).not.toContain("Moved.tsx");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the repository passes the rule", async () => {
  expect(await rule.run({ workspaceRoot, fix: false, flags: new Set() })).toEqual([]);
});
