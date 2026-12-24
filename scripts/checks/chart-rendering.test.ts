import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { charts } from "../../packages/ui/src/charts/core/svg";
import { rule } from "./chart-rendering";

const findings = async (files: Record<string, string>, packages = ["demo", "ui", "cloud", "ssr"]) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-chart-rendering-"));
  try {
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ workspaces: { packages: packages.map((id) => `apps/cloud/services/${id}`) } }),
    );
    for (const [file, source] of Object.entries(files)) {
      const path = join(root, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, source);
    }
    const found = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    for (const finding of found) {
      expect(finding.message).toMatch(/Raw chart renderer|charts need an island for tooltips and keyboard inspection/);
    }
    return found.map((finding) => `${relative(root, finding.file ?? "")}:${finding.line}`).sort();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test.each([
  ["named renderer", "import { bar } from '@k2b/ui/charts/core';", 1],
  ["aliased renderer", "import { line as drawLine } from '@k2b/ui/charts/core';", 1],
  ["multi-line import", "import {\n  computeDomain,\n  bar,\n} from '@k2b/ui/charts/core';", 3],
  ["charts namespace", "import { charts } from '@k2b/ui/charts/core';", 1],
  ["namespace property", "import * as s from '@k2b/ui/charts/core';\ns.charts.line({});", 2],
  ["namespace renderer", "import * as s from '@k2b/ui/charts/core';\ns.bar({});", 2],
  ["namespace element", "import * as s from '@k2b/ui/charts/core';\ns['charts'].line({});", 2],
  ["namespace destructuring", "import * as s from '@k2b/ui/charts/core';\nconst { charts: draw } = s;", 2],
  ["named re-export", "export { bar as drawBar } from '@k2b/ui/charts/core';", 1],
  ["star re-export", "export * from '@k2b/ui/charts/core';", 1],
  ["namespace re-export", "export * as x from '@k2b/ui/charts/core';", 1],
  ["dynamic destructuring", "const { line } = await import('@k2b/ui/charts/core');", 1],
  ["dynamic then destructuring", "import('@k2b/ui/charts/core').then(({ bar }) => bar({}));", 1],
  ["dynamic then function", "import('@k2b/ui/charts/core').then(function ({ charts: draw }) {});", 1],
  ["dynamic property", "(await import('@k2b/ui/charts/core')).charts.bar({});", 1],
  ["dynamic element", "(await import('@k2b/ui/charts/core'))['bar']({});", 1],
  ["bound dynamic namespace", "const s = await import('@k2b/ui/charts/core');\ns.bar({});", 2],
  ["bound dynamic destructuring", "const s = await import('@k2b/ui/charts/core');\nconst { line } = s;", 2],
  ["runtime renderer inventory", `import { ${Object.keys(charts).at(-1)} } from '@k2b/ui/charts/core';`, 1],
] as const)("reports raw renderers from the pure chart core: %s", async (_name, source, line) => {
  expect(await findings({ "apps/cloud/services/demo/src/plot.ts": source })).toEqual([`apps/cloud/services/demo/src/plot.ts:${line}`]);
});

test("reports each offending named import or access once", async () => {
  expect(
    await findings({
      "apps/cloud/services/demo/src/plot.ts":
        "import { bar, line } from '@k2b/ui/charts/core';\nimport * as s from '@k2b/ui/charts/core';\ns.charts.line({});",
    }),
  ).toEqual(["apps/cloud/services/demo/src/plot.ts:1", "apps/cloud/services/demo/src/plot.ts:1", "apps/cloud/services/demo/src/plot.ts:3"]);
});

test.each([
  "import { computeDomain, type ChartKind } from '@k2b/ui/charts/core';",
  "import type { charts } from '@k2b/ui/charts/core';",
  "import { type bar } from '@k2b/ui/charts/core';",
  "export type { charts } from '@k2b/ui/charts/core';",
  "import * as s from '@k2b/ui/charts/core'; s.niceStep;",
  "const { computeDomain } = await import('@k2b/ui/charts/core');",
  "import { charts, bar } from '@k2b/ui/charts/other';",
])("accepts helpers and type-only chart core use: %s", async (source) => {
  expect(await findings({ "apps/cloud/services/demo/src/plot.ts": source })).toEqual([]);
});

test.each([
  "packages/ui/src/content/Chart.tsx",
  "apps/cloud/services/assistant/src/chat-code/runtime/lib.ts",
  "apps/cloud/services/assistant/src/chat-code/runtime/chart-renderers-rare.ts",
  "apps/cloud/services/assistant/src/chat-code/runtime/chart-kind-barGauge.ts",
  "apps/cloud/services/assistant/src/chat-code/runtime/chart-kind-sankey.ts",
  "packages/editor/src/charts.ts",
  "apps/cloud/services/demo/src/plot.test.ts",
  "apps/cloud/services/demo/src/plot.spec.tsx",
  "apps/cloud/services/demo/src/plot.browser-harness.tsx",
  "apps/cloud/services/demo/src/plot.browser-fixture.ts",
  "apps/cloud/services/demo/src/plot.browser-suite.tsx",
  "apps/cloud/services/demo/fixture/plot.tsx",
  "apps/cloud/services/demo/scripts/plot.ts",
  "apps/cloud/docs/scripts/plot.ts",
])("skips raw renderers in %s", async (path) => {
  expect(await findings({ [path]: "import { charts } from '@k2b/ui/charts/core';" })).toEqual([]);
});

test.each([
  "apps/cloud/services/unlisted/src/plot.ts",
  "apps/cloud/docs/src/plot.tsx",
  "packages/ui/src/content/Other.tsx",
  "apps/cloud/services/demo/src/artifacts/runtime/chart-kind-gauge.ts",
  "apps/cloud/services/assistant/src/frontend/chart-kind-gauge.ts",
  "apps/cloud/services/assistant/src/chat-code/runtime/other.ts",
  "apps/cloud/services/assistant/src/chat-code/runtime/chart-kind-gauge/other.ts",
])("guards raw renderers in %s", async (path) => {
  expect(await findings({ [path]: "import { bar } from '@k2b/ui/charts/core';" })).toEqual([`${path}:1`]);
});

test("the Assistant workspace has no Studio exemption", async () => {
  expect(
    (
      await findings({
        "apps/cloud/services/assistant/src/frontend/AssistantWorkspace.island.tsx": "import { charts } from '@k2b/ui/charts/core';",
      })
    ).length,
  ).toBeGreaterThan(0);
});

const panel = "import { Chart } from '@k2b/ui';\nexport const Panel = () => <Chart kind='bar' data={[]} />;";
const panelPath = "apps/cloud/services/demo/src/frontend/Panel.tsx";
const panelFinding = `${panelPath}:2`;

test("reports a chart component imported from a server page", async () => {
  expect(
    await findings({ [panelPath]: panel, "apps/cloud/services/demo/src/frontend/page.tsx": "import { Panel } from './Panel';" }),
  ).toEqual([panelFinding]);
});

test.each(["island.tsx", "client.tsx"])("accepts a component imported only from .%s", async (extension) => {
  expect(
    await findings({ [panelPath]: panel, [`apps/cloud/services/demo/src/frontend/Page.${extension}`]: "import { Panel } from './Panel';" }),
  ).toEqual([]);
});

// @k2b/ssr discovers only `*.{island,client}.tsx` as browser entries.
test.each(["island.ts", "client.ts"])("does not treat .%s as a browser entry", async (extension) => {
  expect(
    await findings({ [panelPath]: panel, [`apps/cloud/services/demo/src/frontend/Page.${extension}`]: "import { Panel } from './Panel';" }),
  ).toEqual([panelFinding]);
});

const islandPath = "apps/cloud/services/demo/src/frontend/Panel.island.tsx";
const island = "import { Chart } from '@k2b/ui';\nexport const Inline = () => <Chart kind='bar' data={[]} />;\nexport default Inline;";

// @k2b/ssr wraps only the default import of an island in its browser entry.
test.each([
  ["import Panel from './Panel.island';", []],
  ["import Panel, { type Props } from './Panel.island';", []],
  ["import './Panel.island';", []],
  ["import { Inline } from './Panel.island';", [`${islandPath}:2`]],
  ["import Panel, { Inline } from './Panel.island';", [`${islandPath}:2`]],
  ["import * as panel from './Panel.island';", [`${islandPath}:2`]],
  ["export { Inline } from './Panel.island';", [`${islandPath}:2`]],
  ["const panel = import('./Panel.island');", [`${islandPath}:2`]],
] as const)("checks how a server page imports an island: %s", async (dependency, expected) => {
  expect(await findings({ [islandPath]: island, "apps/cloud/services/demo/src/frontend/page.tsx": dependency })).toEqual([...expected]);
});

test("named island imports from another island stay hydrated", async () => {
  expect(
    await findings({
      [islandPath]: island,
      "apps/cloud/services/demo/src/frontend/Other.island.tsx": "import { Inline } from './Panel.island';",
    }),
  ).toEqual([]);
});

test.each([".", "./"])("resolves the bare directory import '%s' through its index", async (specifier) => {
  const files = {
    [panelPath]: panel,
    "apps/cloud/services/demo/src/frontend/index.ts": "export { Panel } from './Panel';",
  };
  expect(
    await findings({ ...files, "apps/cloud/services/demo/src/frontend/Page.island.tsx": `import { Panel } from '${specifier}';` }),
  ).toEqual([]);
  expect(await findings({ ...files, "apps/cloud/services/demo/src/frontend/page.tsx": `import { Panel } from '${specifier}';` })).toEqual([
    panelFinding,
  ]);
});

test("resolves the bare parent import '..' through its index", async () => {
  const files = {
    [panelPath]: panel,
    "apps/cloud/services/demo/src/frontend/index.ts": "export { Panel } from './Panel';",
  };
  expect(
    await findings({ ...files, "apps/cloud/services/demo/src/frontend/pages/Page.island.tsx": "import { Panel } from '..';" }),
  ).toEqual([]);
  expect(await findings({ ...files, "apps/cloud/services/demo/src/frontend/pages/page.tsx": "import { Panel } from '..';" })).toEqual([
    panelFinding,
  ]);
});

test.each([
  ["Chart as Plot", "Plot", ""],
  ["ChartExplorer", "ChartExplorer", ""],
  ["ChartSnapshotView", "ChartSnapshotView", ""],
  ["StatCell", "StatCell", " trend={[1, 2]}"],
  ["StatCell as Cell", "Cell", " trend={[1, 2]}"],
] as const)("detects the local chart binding %s", async (binding, tag, attributes) => {
  expect(await findings({ [panelPath]: `import { ${binding} } from '@k2b/ui';\nconst Page = () => <${tag}${attributes} />;` })).toEqual([
    panelFinding,
  ]);
});

test.each(["Chart", "ChartExplorer", "ChartSnapshotView", "StatCell"])("detects namespace UI.%s", async (tag) => {
  const attribute = tag === "StatCell" ? " trend={[1, 2]}" : "";
  expect(await findings({ [panelPath]: `import * as UI from '@k2b/ui';\nconst Page = () => <UI.${tag}${attribute} />;` })).toEqual([
    panelFinding,
  ]);
});

test("reports only the first chart element in a module", async () => {
  expect(await findings({ [panelPath]: `${panel}\nconst Other = () => <Chart />;` })).toEqual([panelFinding]);
});

test.each([
  "import { StatCell } from '@k2b/ui'; const Page = () => <StatCell label='Count' value='1' />;",
  "import * as UI from '@k2b/ui'; const Page = () => <UI.StatCell />;",
  "import { Chart } from './other'; const Page = () => <Chart />;",
  "import type { Chart } from '@k2b/ui'; const Page = () => <Chart />;",
  "import { type Chart } from '@k2b/ui'; const Page = () => <Chart />;",
  "const Chart = () => null; const Page = () => <Chart />;",
])("accepts JSX without a value-bound shared chart: %s", async (source) => {
  expect(await findings({ [panelPath]: source })).toEqual([]);
});

test.each([
  "import type { X } from './Panel';",
  "import { type X } from './Panel';",
  "export type { X } from './Panel';",
  "export { type X } from './Panel';",
])("ignores a page's type-only dependency: %s", async (dependency) => {
  expect(
    await findings({
      [panelPath]: panel,
      "apps/cloud/services/demo/src/frontend/Page.island.tsx": "import { Panel } from './Panel';",
      "apps/cloud/services/demo/src/frontend/page.tsx": dependency,
    }),
  ).toEqual([]);
});

test("a type-only island import leaves the component without a value importer", async () => {
  expect(
    await findings({ [panelPath]: panel, "apps/cloud/services/demo/src/frontend/Page.island.tsx": "import type { X } from './Panel';" }),
  ).toEqual([panelFinding]);
});

test.each(["page.tsx", "Page.island.tsx"])("follows re-export barrels imported by %s", async (entry) => {
  expect(
    await findings({
      [panelPath]: panel,
      "apps/cloud/services/demo/src/frontend/index.ts": "export { Panel } from './Panel';",
      [`apps/cloud/services/demo/src/frontend/${entry}`]: "import { Panel } from './index';",
    }),
  ).toEqual(entry === "page.tsx" ? [panelFinding] : []);
});

test.each([
  "import { Panel } from '@/frontend/Panel';",
  "import Panel from './Panel';",
  "import './Panel';",
  "import {} from './Panel';",
  "export * from './Panel';",
  "export * as plots from './Panel';",
  "const plot = import('./Panel');",
  "import { Panel } from './Panel.js';",
  "import { Panel } from './Panel.jsx';",
] as const)("follows value dependency: %s", async (dependency) => {
  expect(await findings({ [panelPath]: panel, "apps/cloud/services/demo/src/frontend/Page.island.tsx": dependency })).toEqual([]);
  expect(await findings({ [panelPath]: panel, "apps/cloud/services/demo/src/frontend/page.tsx": dependency })).toEqual([panelFinding]);
});

test.each(["index.ts", "index.tsx"])("resolves directory imports through %s", async (index) => {
  expect(
    await findings({
      [panelPath]: panel,
      [`apps/cloud/services/demo/src/frontend/plots/${index}`]: "export { Panel } from '../Panel';",
      "apps/cloud/services/demo/src/frontend/Page.island.tsx": "import { Panel } from './plots';",
    }),
  ).toEqual([]);
});

test("a server importer still fails when an island also imports the component", async () => {
  expect(
    await findings({
      [panelPath]: panel,
      "apps/cloud/services/demo/src/frontend/Page.island.tsx": "import { Panel } from './Panel';",
      "apps/cloud/services/demo/src/frontend/page.tsx": "import { Panel } from './Panel';",
    }),
  ).toEqual([panelFinding]);
});

test.each(["test.ts", "spec.tsx", "browser-harness.tsx", "browser-fixture.ts", "browser-suite.tsx"])(
  "excludes .%s modules as chart renderers and importers",
  async (extension) => {
    expect(
      await findings({
        [panelPath]: panel,
        "apps/cloud/services/demo/src/frontend/Page.island.tsx": "import { Panel } from './Panel';",
        [`apps/cloud/services/demo/src/frontend/page.${extension}`]: `import { Panel } from './Panel';\n${panel}`,
      }),
    ).toEqual([]);
  },
);

test("fixture and cross-package imports cannot hydrate a module", async () => {
  expect(
    await findings(
      {
        [panelPath]: panel,
        "apps/cloud/services/demo/fixture/Page.island.tsx": "import { Panel } from '../src/frontend/Panel';",
        "apps/cloud/services/other/src/Page.island.tsx": "import { Panel } from '../../demo/src/frontend/Panel';",
      },
      ["demo", "other"],
    ),
  ).toEqual([panelFinding]);
});

test.each(["ui", "cloud", "ssr"])("exempts the %s library from island requirements", async (id) => {
  expect(await findings({ [`apps/cloud/services/${id}/src/Panel.tsx`]: panel })).toEqual([]);
});

test("docs and non-workspace packages are exempt from island requirements", async () => {
  expect(await findings({ "apps/cloud/docs/src/Panel.tsx": panel, "apps/cloud/services/unlisted/src/Panel.tsx": panel })).toEqual([]);
});

test("a cycle with no server entry counts as hydrated", async () => {
  expect(
    await findings({
      [panelPath]: `${panel}\nimport './Other';`,
      "apps/cloud/services/demo/src/frontend/Other.tsx": "import './Panel';",
    }),
  ).toEqual([]);
});

test.each(["A", "Z"])("does not cache a cycle before checking server importers (%s)", async (prefix) => {
  expect(
    await findings({
      [panelPath]: `${panel}\nimport './${prefix}Other';`,
      [`apps/cloud/services/demo/src/frontend/${prefix}Other.tsx`]: `${panel}\nimport './Panel';`,
      "apps/cloud/services/demo/src/frontend/page.tsx": `import './${prefix}Other';`,
    }),
  ).toEqual([`apps/cloud/services/demo/src/frontend/${prefix}Other.tsx:2`, panelFinding].sort());
});

test("names the server importer, or that no island imports the module", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-chart-rendering-"));
  try {
    await writeFile(join(root, "package.json"), JSON.stringify({ workspaces: { packages: ["apps/cloud/services/demo"] } }));
    const write = async (file: string, source: string) => {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), source);
    };
    await write(panelPath, panel);
    await write("apps/cloud/services/demo/src/frontend/Page.island.tsx", "import { Panel } from './Panel';");
    await write("apps/cloud/services/demo/src/pages/page.tsx", "import { Panel } from '../frontend/Panel';");
    await write("apps/cloud/services/demo/src/frontend/Lonely.tsx", panel);
    const messages = (await rule.run({ workspaceRoot: root, fix: false, flags: new Set() })).map(
      (finding) => `${relative(root, finding.file ?? "")}: ${finding.message}`,
    );
    expect(messages.sort()).toEqual([
      expect.stringContaining("apps/cloud/services/demo/src/frontend/Lonely.tsx: <Chart> renders outside an island (no island imports it)"),
      expect.stringContaining(
        "apps/cloud/services/demo/src/frontend/Panel.tsx: <Chart> renders outside an island (../pages/page.tsx imports it outside an island)",
      ),
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const entry of ["@k2b/ui", "@k2b/ui/charts"]) {
  test.each([
    ["Chart", "Chart.Bar"],
    ["Chart as Plot", "Plot.Pie"],
  ])(`requires an island for ${entry} named namespace member %s`, async (binding, tag) => {
    const source = `import { ${binding} } from '${entry}';\nexport const Panel = () => <${tag} data={[]} />;`;
    expect(await findings({ [panelPath]: source })).toEqual([panelFinding]);
    expect(
      await findings({ [panelPath]: source, "apps/cloud/services/demo/src/frontend/Page.island.tsx": "import { Panel } from './Panel';" }),
    ).toEqual([]);
  });
  test.each(["UI.Chart", "UI.Chart.Line", "UI.Chart.StateTimeline"])(`requires an island for ${entry} module namespace %s`, async (tag) => {
    expect(await findings({ [panelPath]: `import * as UI from '${entry}';\nconst Panel = () => <${tag} />;` })).toEqual([panelFinding]);
  });
}

// The pure entry is also a raw drawing boundary: server preparation does not attach inspection.
test.each(["@k2b/ui/charts/core", "@k2b/ui/charts"])("guards raw renderers from %s", async (entry) => {
  for (const source of [
    `import { renderChartSvg } from '${entry}';`,
    `import { toSvg as draw } from '${entry}';`,
    `import { layout } from '${entry}';`,
    `import * as core from '${entry}'; core.charts.bar({});`,
    `const { renderBarChartSvg } = await import('${entry}');`,
    `import('${entry}').then(({ renderStateTimelineSvg }) => {});`,
    `export { charts } from '${entry}';`,
  ])
    expect(await findings({ "apps/cloud/services/demo/src/plot.ts": source })).toEqual(["apps/cloud/services/demo/src/plot.ts:1"]);
});

test("accepts pure snapshot preparation and numeric helpers", async () => {
  expect(
    await findings({
      "apps/cloud/services/demo/src/plot.ts": `
    import { prepareChartSnapshot, computeDomain, niceStep, barChartLayout, type ChartKind } from '@k2b/ui/charts/core';
    export { Chart } from '@k2b/ui/charts';
  `,
    }),
  ).toEqual([]);
});
