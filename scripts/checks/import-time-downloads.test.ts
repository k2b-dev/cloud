import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./import-time-downloads";

const findings = async (files: Record<string, string>) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-import-time-downloads-"));
  try {
    for (const [path, source] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), source);
    }
    const found = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    return found.map((finding) => `${relative(root, finding.file ?? "")}:${finding.line}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

const downloader = 'export async function ensureFixtures() {\n  return await fetch("https://example.com/a.zip");\n}\n';
const reader = 'export async function cachedFixtures() {\n  return await Bun.file("cache/a.zip").exists();\n}\n';

test("reports a test that downloads while it loads", async () => {
  expect(
    await findings({
      // #4562's shape: the test awaits the fixture download at its top level.
      "apps/cloud/services/demo/scripts/fixtures.ts": downloader,
      "apps/cloud/services/demo/src/top.test.ts":
        'import { ensureFixtures } from "../scripts/fixtures";\nconst cache = await ensureFixtures();\n',
      "apps/cloud/services/demo/src/namespace.test.ts":
        'import * as fixtures from "../scripts/fixtures";\n\nawait fixtures.ensureFixtures();\n',
      "apps/cloud/services/demo/src/direct.test.ts": 'const response = await fetch("https://example.com/data.json");\n',
      "apps/cloud/services/demo/src/block.test.ts":
        'import { ensureFixtures } from "../scripts/fixtures";\nif (process.env.CI) {\n  await ensureFixtures();\n}\n',
    }),
  ).toEqual([
    "apps/cloud/services/demo/src/block.test.ts:3",
    "apps/cloud/services/demo/src/direct.test.ts:1",
    "apps/cloud/services/demo/src/namespace.test.ts:3",
    "apps/cloud/services/demo/src/top.test.ts:2",
  ]);
});

test("allows a cache read at load time and downloads inside tests", async () => {
  expect(
    await findings({
      "apps/cloud/services/demo/scripts/fixtures.ts": downloader,
      "apps/cloud/services/demo/scripts/cache.ts": reader,
      "apps/cloud/services/demo/src/cached.test.ts":
        'import { cachedFixtures } from "../scripts/cache";\nconst cache = await cachedFixtures();\n',
      "apps/cloud/services/demo/src/inside.test.ts":
        'import { test } from "bun:test";\nimport { ensureFixtures } from "../scripts/fixtures";\ntest("downloads", async () => {\n  await ensureFixtures();\n});\n',
      // The integration gate probes the targets a run configures.
      "scripts/fixtures/test-infra.ts":
        'export async function requireInfra() {\n  await fetch(process.env.CLOUD_TEST_FILEGATE_URL ?? "");\n}\n',
      "apps/cloud/services/demo/src/gated.test.ts":
        'import { requireInfra } from "../../../scripts/fixtures/test-infra";\nawait requireInfra();\n',
      // A script, not a test file, may download at its top level.
      "apps/cloud/services/demo/scripts/run.ts": 'import { ensureFixtures } from "./fixtures";\nawait ensureFixtures();\n',
    }),
  ).toEqual([]);
});
