import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./viewport-height";

test("rejects large-viewport height classes in package TSX, including variants and dynamic classes", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-viewport-height-rule-"));
  try {
    const files = {
      "package.json": JSON.stringify({ workspaces: { packages: ["apps/cloud/services/demo", "packages/ui"] } }),
      "apps/cloud/services/demo/src/page.tsx": '<main class="md:h-screen" />\n<main class={full ? "h-screen" : "min-h-screen"} />',
      "packages/ui/src/page.tsx": '<main class="min-h-screen" />',
      "apps/cloud/services/demo/src/valid.tsx": '<main class="h-dvh min-h-dvh max-h-[85vh] min-h-[50vh]" />',
      "apps/cloud/services/demo/src/page.browser.test.tsx": '<main class="h-screen min-h-screen" />',
      "apps/cloud/services/demo/src/page.spec.tsx": '<main class="h-screen" />',
      "apps/cloud/services/demo/src/helper.ts": 'const example = "h-screen";',
      "apps/cloud/services/demo/test/page.tsx": '<main class="h-screen" />',
    };
    for (const [path, source] of Object.entries(files)) {
      const file = join(root, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, source);
    }
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    expect(findings.map(({ file, line }) => `${relative(root, file!)}:${line}`).sort()).toEqual([
      "apps/cloud/services/demo/src/page.tsx:1",
      "apps/cloud/services/demo/src/page.tsx:2",
      "apps/cloud/services/demo/src/page.tsx:2",
      "packages/ui/src/page.tsx:1",
    ]);
    expect(findings.every(({ message }) => message.includes("dvh"))).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
