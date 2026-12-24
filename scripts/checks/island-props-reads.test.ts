import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./island-props-reads";

const findings = async (files: Record<string, string>) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-island-props-reads-"));
  try {
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ workspaces: { packages: ["apps/cloud/services/example", "packages/ssr"] } }),
    );
    for (const [path, source] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), source);
    }
    const found = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    return found.map((finding) => `${relative(root, finding.file ?? "")}:${finding.line}`).sort();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("reports test code that reads island props from the former data-props attribute", async () => {
  expect(
    await findings({
      "apps/cloud/services/example/src/pages.integration.test.ts":
        'const islandBytes = (html: string) =>\n  [...html.matchAll(/<solid-island\\b[^>]*?\\bdata-props="([^"]*)"/g)].length;\n',
      "apps/cloud/services/example/src/Page.browser-harness.tsx": "const props = JSON.parse(island.dataset.props);\n",
      "apps/cloud/services/example/src/Page.fixture.ts": "island.dataset['props'];\n",
      "scripts/perf/measure.ts": "\nconst text = element.getAttribute('data-props');\n",
      "tests/integration/page.test.tsx": "expect(html).toContain('data-props=');\n",
    }),
  ).toEqual([
    "apps/cloud/services/example/src/Page.browser-harness.tsx:1",
    "apps/cloud/services/example/src/Page.fixture.ts:1",
    "apps/cloud/services/example/src/pages.integration.test.ts:2",
    "scripts/perf/measure.ts:2",
    "tests/integration/page.test.tsx:1",
  ]);
});

test("accepts the helper, own attributes, application code and @k2b/ssr's own format tests", async () => {
  expect(
    await findings({
      "apps/cloud/services/example/src/pages.render.test.ts":
        'import { islandProps } from "../../../scripts/fixtures/island-props";\nexpect(islandProps(html).total).toBeLessThan(20_000);\n',
      "apps/cloud/services/example/src/Map.browser.test.ts": "const props = JSON.parse(root.dataset.mapProps); // data-map-props\n",
      "apps/cloud/services/example/src/Page.tsx": 'export const Page = () => <div data-props="x" />;\n',
      "packages/ssr/test/unit/transform.test.ts": 'expect(html).not.toContain("data-props");\n',
    }),
  ).toEqual([]);
});
