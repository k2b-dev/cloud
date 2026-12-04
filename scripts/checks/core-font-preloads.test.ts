import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./core-font-preloads";

const run = async (files: Record<string, string>, fix = false) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-core-font-preloads-"));
  try {
    const sources: Record<string, string> = {
      "package.json": JSON.stringify({ workspaces: { packages: ["packages/demo"] } }),
      "packages/demo/package.json": JSON.stringify({ name: "demo" }),
      ...files,
    };
    for (const [path, source] of Object.entries(sources)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), source);
    }
    const found = await rule.run({ workspaceRoot: root, fix, flags: new Set() });
    const baseline = await readFile(join(root, "scripts/checks/core-font-preloads.baseline"), "utf8").catch(() => "");
    return { found: found.map((finding) => relative(root, finding.file ?? "")), baseline };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

const builds = 'await buildFontAssets(publicDir);\nconst head = `<link rel="stylesheet" href="/public/fonts.css">`;\n';
const preloads = `${builds}const plex = plexPreloads("/public/fonts/");\n`;

test("a test or fixture that builds Core's fonts.css preloads its faces; the build scripts serve real pages", async () => {
  const { found } = await run({
    "packages/demo/src/page.browser.test.ts": preloads,
    "packages/demo/src/admin/Area.browser-fixture.ts": preloads,
    "packages/demo/scripts/build-extras.ts": builds,
    "packages/demo/src/other.browser.test.ts": 'await page.goto("/");\n',
  });
  expect(found).toEqual([]);
});

test("a browser test, a fixture or an import of the builder without plexPreloads is reported (#4612)", async () => {
  const { found } = await run({
    "packages/demo/src/code/page.browser.test.ts": builds,
    "packages/demo/src/admin/Area.browser-fixture.ts": builds,
    "packages/demo/src/chat/tabs.browser.test.ts": '(await import("../../scripts/font-assets")).buildFontAssets(publicDir);\n',
  });
  expect(found).toEqual([
    "packages/demo/src/admin/Area.browser-fixture.ts",
    "packages/demo/src/chat/tabs.browser.test.ts",
    "packages/demo/src/code/page.browser.test.ts",
  ]);
});

test("the baseline holds the older files, only shrinks, and --fix drops the migrated ones", async () => {
  const header = "# list\n";
  const files = {
    "scripts/checks/core-font-preloads.baseline": `${header}packages/demo/src/old.browser.test.ts\npackages/demo/src/done.browser.test.ts\n`,
    "packages/demo/src/old.browser.test.ts": builds,
    "packages/demo/src/done.browser.test.ts": preloads,
  };
  expect((await run(files)).found).toEqual(["scripts/checks/core-font-preloads.baseline"]);
  const fixed = await run(files, true);
  expect(fixed.found).toEqual([]);
  expect(fixed.baseline).toContain("packages/demo/src/old.browser.test.ts");
  expect(fixed.baseline).not.toContain("done.browser.test.ts");
});
