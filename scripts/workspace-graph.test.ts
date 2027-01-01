import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { workspaceGraph } from "./workspace-graph";

test("the graph finds relative imports, quoted workspace paths and package names in each workspace's source", async () => {
  const root = mkdtempSync(join(tmpdir(), "cloud-affected-graph-"));
  try {
    const files: Record<string, string> = {
      "package.json": JSON.stringify({
        workspaces: {
          packages: [
            "apps/cloud/services/a",
            "apps/cloud/services/b",
            "apps/cloud/services/c",
            "apps/cloud/services/d",
            "apps/cloud/services/e",
          ],
        },
      }),
      "apps/cloud/services/a/package.json": JSON.stringify({ name: "@x/a" }),
      "apps/cloud/services/b/package.json": JSON.stringify({ name: "@x/b", dependencies: { "@x/a": "workspace:*" } }),
      "apps/cloud/services/c/package.json": JSON.stringify({ name: "@x/c" }),
      "apps/cloud/services/d/package.json": JSON.stringify({ name: "@x/d" }),
      "apps/cloud/services/e/package.json": JSON.stringify({ name: "@x/e" }),
      // A cron line and the MIME type for any file are no workspace globs; a glob over the packages directory is.
      "apps/cloud/services/a/src/schedule.ts": 'export const every = "*/5 * * * *"; export const accept = "*/*";',
      "apps/cloud/services/e/src/walk.test.ts":
        'for await (const path of new Bun.Glob("*/src/skills.ts").scan({ cwd: "../.." })) void path;',
      "apps/cloud/services/c/src/read.test.ts":
        'import { fixture } from "../../a/src/fixture";\nconst page = "apps/cloud/services/b/README.md";',
      "apps/cloud/services/d/src/names.test.ts":
        'import { b } from "@x/b/helpers";\nimport { rule } from "../../../scripts/checks/rule-a";',
      "scripts/checks/rule-a.ts": 'import { listFiles } from "./files";\nexport const rule = 1;',
      "scripts/checks/files.ts": "export const listFiles = 1;",
      "apps/cloud/services/a/node_modules/x/index.ts": 'import "../../../c/src/read.test";',
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    const scanned = workspaceGraph(root);
    expect(scanned.get("apps/cloud/services/b")?.dependsOn).toEqual(["apps/cloud/services/a"]);
    expect(scanned.get("apps/cloud/services/c")?.references.toSorted()).toEqual(["apps/cloud/services/a", "apps/cloud/services/b"]);
    expect(scanned.get("apps/cloud/services/d")?.references).toEqual(["apps/cloud/services/b"]);
    // node_modules are not the workspace's source.
    expect(scanned.get("apps/cloud/services/a")?.references).toEqual([]);
    expect(scanned.get("apps/cloud/services/e")?.references.toSorted()).toEqual([
      "apps/cloud/services/a",
      "apps/cloud/services/b",
      "apps/cloud/services/c",
      "apps/cloud/services/d",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a quote closes only on the same quote character (#4672 review 4)", async () => {
  const root = mkdtempSync(join(tmpdir(), "cloud-affected-quotes-"));
  try {
    const files: Record<string, string> = {
      "package.json": JSON.stringify({ workspaces: { packages: ["apps/cloud/services/a", "apps/cloud/services/b"] } }),
      "apps/cloud/services/a/package.json": JSON.stringify({ name: "@x/a" }),
      "apps/cloud/services/b/package.json": JSON.stringify({ name: "@x/b" }),
      "apps/cloud/services/a/src/reads.test.ts": 'const label = "app\'s"; import { x } from "../../b/src/x";',
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    expect(workspaceGraph(root).get("apps/cloud/services/a")?.references).toEqual(["apps/cloud/services/b"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
