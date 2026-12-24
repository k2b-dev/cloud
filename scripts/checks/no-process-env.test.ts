import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { rule } from "./no-process-env";

test("test fixtures may read child-process flags while application runtime uses env definitions", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-env-fixture-"));
  try {
    await mkdir(join(root, "apps/cloud/services/demo/src"), { recursive: true });
    await writeFile(join(root, "package.json"), JSON.stringify({ workspaces: { packages: ["apps/cloud/services/demo"] } }));
    for (const file of ["worker.ts", "worker.test.ts", "worker.test-fixture.ts", "view.test-fixture.tsx"])
      await writeFile(join(root, "apps/cloud/services/demo/src", file), 'const child = process.env.DEMO_CHILD === "1";');
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    expect(findings.map(({ file }) => file && relative(root, file))).toEqual(["apps/cloud/services/demo/src/worker.ts"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
