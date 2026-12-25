import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { releaseImages, workspaceRoot } from "../workspace";
import { branches, rule } from "./path-filters";

const run = (root: string) => rule.run({ workspaceRoot: root, fix: false, flags: new Set() });

test("writes out nested groups and keeps classes and escapes", () => {
  expect(branches("^(a/|b\\.(yml|json)|c[^/|]*)$|^d")).toEqual(["^a/$", "^b\\.yml$", "^b\\.json$", "^c[^/|]*$", "^d"]);
});

test("reports filters of moved files and accepts the ones that match", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-path-filters-"));
  try {
    const files = {
      "apps/cloud/Dockerfile": "",
      "apps/cloud/services/mail/index.ts": "",
      ".github/workflows/ci.yml": `on: [push]
jobs:
  changes:
    steps:
      - run: |
          match() { grep -qE "$1" <<<"$changed"; }
          shared='^(apps/cloud/(Dockerfile|services/)|styles\\.css)'
          $(match "$shared|^apps/cloud/services/$app/")
          echo "cloud=$(match "$shared")"
          echo "images=$(match '^(apps/cloud/Dockerfile|compose[^/]*\\.yml)')"
`,
      ".github/workflows/mirror.yml": "on:\n  workflow_dispatch:\n  push:\n    paths: [apps/cloud/Dockerfile, Dockerfile]\n",
    };
    for (const [path, source] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), source);
    }
    for (const args of [
      ["init", "--quiet"],
      ["add", "-A"],
    ])
      expect(Bun.spawnSync(["git", ...args], { cwd: root }).exitCode).toBe(0);
    const findings = await run(root);
    expect(findings.map(({ file, message }) => `${relative(root, file!)} ${message.split(" matches")[0]}`)).toEqual([
      ".github/workflows/ci.yml the path filter ^styles\\.css",
      ".github/workflows/ci.yml the path filter ^compose[^/]*\\.yml",
      ".github/workflows/mirror.yml the path filter Dockerfile",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the filters of this repository reach the deployment files and every release Dockerfile", async () => {
  expect(await run(workspaceRoot)).toEqual([]);
  const ci = await Bun.file(join(workspaceRoot, ".github/workflows/ci.yml")).text();
  const images = new RegExp(/echo "images=\$\(match '([^']+)'\)"/.exec(ci)![1]!);
  for (const file of [
    ...releaseImages().map((image) => image.dockerfile),
    ".dockerignore",
    "apps/cloud/Dockerfile.dev",
    "apps/cloud/compose.yml",
    "apps/cloud/compose.dev.yml",
    "apps/cloud/deploy/compose.prod.yml",
    "apps/cloud/deploy/seccomp.json",
    "scripts/fixtures/compose.test-s3.yml",
  ])
    expect({ file, matched: images.test(file) }).toEqual({ file, matched: true });
});
