import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./script-aborts";

const findings = async (files: Record<string, string>) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-script-aborts-"));
  try {
    for (const [path, source] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), source);
    }
    const found = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    return found.map((finding) => `${relative(root, finding.file ?? "")}:${finding.line ?? "-"}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

// Built from parts, so the rule does not take this file for a browser test of its own.
const playwright = `import type { Page } from "${["play", "wright"].join("")}";\n`;

test("accepts a test that aborts one chunk by its name, and one that holds every script without aborting it", async () => {
  expect(
    await findings({
      "apps/cloud/services/demo/src/one.browser.test.ts": `${playwright}await page.route("**/ChatDialogsV2-*.js", (route) => route.abort());\n`,
      "apps/cloud/services/demo/src/held.browser.test.ts": `${playwright}await page.route("**/*.js", async (route) => {\n  await held;\n  await route.continue();\n});\n`,
      // a page without a network: it serves its own document and cuts the rest
      "apps/cloud/services/demo/src/offline.browser.test.ts": `${playwright}await page.route("**/*", (route) =>\n  route.request().url() === "http://localhost/page" ? route.fulfill({ body: html }) : route.abort(),\n);\n`,
      // not a browser test: a fixture's server may answer every script itself
      "apps/cloud/services/demo/src/server.ts": `${playwright}await page.route("**/*.js", (route) => route.abort());\n`,
    }),
  ).toEqual([]);
});

test("reports a test that aborts every script of the page", async () => {
  expect(
    await findings({
      "apps/cloud/services/demo/src/all.browser.test.ts": `${playwright}\nawait page.route("**/*.js", (route) => route.abort());\n`,
      "apps/cloud/services/demo/src/any.browser.test.ts": `${playwright}await page.route('**/*', (route) =>\n  route.abort("failed"),\n);\n`,
    }),
  ).toEqual(["apps/cloud/services/demo/src/all.browser.test.ts:3", "apps/cloud/services/demo/src/any.browser.test.ts:2"]);
});
