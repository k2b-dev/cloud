import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { testGraph } from "./test-jsx-graph";
import { checkSource, rule } from "./test-solid-plugins";

test.each([
  'Bun.plugin(solidTestPlugin("ssr"));',
  'Bun["plugin"](solidTestPlugin("dom"));',
  "const register = Bun.plugin; register(plugin());",
  "const { plugin: register } = Bun; register(plugin());",
  'import { plugin as register } from "bun"; register(plugin());',
  'import "../../ui/test/solid-dom-preload";',
])("rejects process-wide compilation in a render test: %s", (source) => {
  expect(checkSource("apps/cloud/services/demo/src/page.render.test.tsx", source)).toHaveLength(1);
});

test("catches the #3626 pattern and the existing raw SSR preload", async () => {
  expect(
    checkSource(
      "packages/cloud/src/ssr/panel-slot.browser.test.ts",
      "const { plugin } = createConfig({ dev: true, rootDir: root });\nBun.plugin(plugin());",
    ).map(({ line }) => line),
  ).toEqual([2]);
  expect(
    checkSource(
      "apps/cloud/services/assistant/src/frontend/AssistantAuthoringStop.render.test.ts",
      'import { solidTestPlugin } from "../../../ui/test/solid-test-plugin";\nBun.plugin(solidTestPlugin("ssr"));',
    ).map(({ line }) => line),
  ).toEqual([2]);
  expect(
    checkSource(
      "packages/ui/test/solid-ssr-preload.ts",
      'import { solidTestPlugin } from "./solid-test-plugin";\nBun.plugin(solidTestPlugin("ssr"));',
    ),
  ).toHaveLength(1);
  const helper = await readFile(join(import.meta.dir, "../../packages/ui/test/ssr-test-plugin.ts"), "utf8");
  expect(checkSource("packages/ui/test/ssr-test-plugin.ts", helper)).toEqual([]);
});

test("allows the shared helper, runner preload and build-local server and browser compilers", () => {
  expect(checkSource("packages/ui/test/solid-dom-preload.ts", 'Bun.plugin(solidTestPlugin("dom"));')).toEqual([]);
  expect(
    checkSource(
      "apps/cloud/services/demo/src/page.browser.test.ts",
      `
import { registerSsrTestPlugin } from "../../../../../packages/ui/test/ssr-test-plugin";
registerSsrTestPlugin({ dev: true, rootDir: root });
await Bun.build({ plugins: [solidTestPlugin("dom")] });
await Bun.build({ plugins: [solidTestPlugin("ssr")] });
const child = "Bun.plugin(fixturePlugin())";
// Bun.plugin(fixturePlugin());
`,
    ),
  ).toEqual([]);
});

test("allows the time limit of browser tests its listener, and no other file beside it", async () => {
  const limit = await readFile(join(import.meta.dir, "../../packages/ui/test/browser-test-limit.ts"), "utf8");
  expect(limit).toContain("Bun.plugin(");
  expect(checkSource("packages/ui/test/browser-test-limit.ts", limit)).toEqual([]);
  for (const file of [
    "packages/ui/test/browser.ts",
    "packages/ui/test/browser-budget.ts",
    "apps/cloud/services/demo/test/browser-test-limit.ts",
  ])
    expect(checkSource(file, limit)).toHaveLength(1);
});

test("keeps the SSR helper out of the runner's DOM suites", () => {
  for (const file of ["apps/cloud/services/demo/src/page.behavior.test.tsx", "packages/ssr/test/browser/page.test.tsx"])
    for (const compiler of ["ssr-test-plugin", "solid-ssr-preload"])
      expect(checkSource(file, `import "../../../ui/test/${compiler}";`)).toHaveLength(1);
});

test("checks test helpers as well as test files, without interpreting child-process strings", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-test-solid-plugins-"));
  const files = {
    "apps/cloud/services/demo/src/page.render.test.tsx": "Bun.plugin(plugin());",
    "apps/cloud/services/demo/src/page.browser-harness.tsx": "Bun.plugin(plugin());",
    "apps/cloud/services/demo/src/page.shell-fixture.ts": "Bun.plugin(plugin());",
    "apps/cloud/services/demo/src/page.browser-server.ts": "Bun.plugin(plugin());",
    "apps/cloud/services/demo/test/preload.ts": "Bun.plugin(plugin());",
    "apps/cloud/services/demo/src/child.test.ts": 'const script = "Bun.plugin(plugin())";',
    "apps/cloud/services/demo/src/start.ts": "Bun.plugin(plugin());",
    "packages/ui/test/solid-dom-preload.ts": 'Bun.plugin(solidTestPlugin("dom"));',
  };
  for (const [path, source] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), source);
  }
  const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
  expect(findings.map(({ file }) => file?.slice(root.length + 1)).sort()).toEqual([
    "apps/cloud/services/demo/src/page.browser-harness.tsx",
    "apps/cloud/services/demo/src/page.browser-server.ts",
    "apps/cloud/services/demo/src/page.render.test.tsx",
    "apps/cloud/services/demo/src/page.shell-fixture.ts",
    "apps/cloud/services/demo/test/preload.ts",
  ]);
});

// #4404: a file that registers the SSR compiler itself is compiled before that, so its own JSX fails on load
test("a file that registers the SSR compiler writes no JSX of its own", () => {
  const register =
    'import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";\nregisterSsrTestPlugin({ dev: true, rootDir: "/tmp/x" });\n';
  const withJsx = checkSource("packages/ui/src/content/a.render.test.tsx", `${register}void (() => <Calendar date="2026-07-15" />);\n`);
  expect(withJsx.map((finding) => [finding.line, finding.message.split(",")[0]])).toEqual([
    [3, "This file registers the SSR compiler itself"],
  ]);
  expect(checkSource("packages/ui/src/content/b.render.test.tsx", `${register}void (() => createComponent(Calendar, {}));\n`)).toEqual([]);
  // JSX is fine where nothing registers in the file: a module it imports after the registration
  expect(checkSource("packages/ui/src/content/c.test-fixture.tsx", "export const C = () => <div />;\n")).toEqual([]);
});

// #7508: a test that loads JSX and gets no compiler is red by itself, or only behind a file that registered one
const register = (up: string) =>
  `import { registerSsrTestPlugin } from "${up}/packages/ui/test/ssr-test-plugin";\nregisterSsrTestPlugin({ dev: true, rootDir: import.meta.dir });\n`;

/** A small repository with a UI and an app package, with the given files in it. */
const repository = async (files: Record<string, string>): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "cloud-test-jsx-graph-"));
  const all = {
    "package.json": JSON.stringify({ workspaces: { packages: ["packages/*"] } }),
    "packages/ui/package.json": JSON.stringify({ name: "@demo/ui", exports: { ".": "./src/index.ts", "./*": "./src/*.tsx" } }),
    "packages/ui/test/ssr-test-plugin.ts": "export const registerSsrTestPlugin = (options) => Bun.plugin(options);",
    "packages/ui/src/View.tsx": "export const View = () => <div />;",
    "packages/ui/src/Types.tsx": "export type Size = number; export const size = (value: Size) => value;",
    "packages/ui/src/index.ts": 'export * from "./View";',
    "packages/ui/src/middle.ts": 'import { View } from "./View";\nexport const view = () => View;',
    "packages/app/package.json": JSON.stringify({ name: "@demo/app", imports: { "#views": "../ui/src/View.tsx" } }),
    "packages/app/tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
    ...files,
  };
  for (const [path, source] of Object.entries(all)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), source);
  }
  return root;
};

/** The test files of `files` that the rule reports for loading JSX, each with the chain of its message. */
const loadsJsx = async (files: Record<string, string>): Promise<Record<string, string>> => {
  const root = await repository(files);
  const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
  await rm(root, { recursive: true, force: true });
  return Object.fromEntries(
    findings
      .filter(({ message }) => message.startsWith("Loads JSX"))
      .map(({ file, message }) => [file!.slice(root.length + 1), message.split(": ")[1]!.split(". Put")[0]!.replaceAll(`${root}/`, "")]),
  );
};

test("follows static imports, re-exports, import() and package names to the file with JSX", async () => {
  expect(
    await loadsJsx({
      "packages/ui/src/direct.test.ts": 'import { View } from "./View";\nView();',
      "packages/ui/src/through.test.ts": 'import { view } from "./middle";\nview();',
      "packages/ui/src/later.test.ts": 'test("a", async () => { await import("./middle"); });',
      "packages/ui/src/required.test.ts": 'test("a", () => require("./View"));',
      "packages/app/src/package.test.ts": 'import { View } from "@demo/ui";\nView();',
      "packages/app/src/subpath.test.ts": 'import { View } from "@demo/ui/View";\nView();',
      "packages/app/src/alias.test.ts": 'import { screen } from "@/screen";\nscreen();',
      "packages/app/src/screen.ts": 'import { View } from "#views";\nexport const screen = () => View;',
      "packages/app/src/own.test.tsx": "export const own = <div />;",
    }),
  ).toEqual({
    "packages/ui/src/direct.test.ts": "packages/ui/src/direct.test.ts -> packages/ui/src/View.tsx",
    "packages/ui/src/through.test.ts": "packages/ui/src/through.test.ts -> packages/ui/src/middle.ts -> packages/ui/src/View.tsx",
    "packages/ui/src/later.test.ts": "packages/ui/src/later.test.ts -> packages/ui/src/middle.ts -> packages/ui/src/View.tsx",
    "packages/ui/src/required.test.ts": "packages/ui/src/required.test.ts -> packages/ui/src/View.tsx",
    "packages/app/src/package.test.ts": "packages/app/src/package.test.ts -> packages/ui/src/index.ts -> packages/ui/src/View.tsx",
    "packages/app/src/subpath.test.ts": "packages/app/src/subpath.test.ts -> packages/ui/src/View.tsx",
    "packages/app/src/alias.test.ts": "packages/app/src/alias.test.ts -> packages/app/src/screen.ts -> packages/ui/src/View.tsx",
    "packages/app/src/own.test.tsx": "packages/app/src/own.test.tsx",
  });
});

test("reports nothing for what a test process does not load", async () => {
  expect(
    await loadsJsx({
      "packages/ui/src/types.test.ts": `
        import type { View } from "./View";
        import { type View as Other } from "./View";
        import { View as Unused } from "./View";
        import { size, type Size } from "./Types";
        const value: Size | Unused | Other | typeof View | undefined = undefined;
        size(1);`,
      "packages/ui/src/text.test.ts": `
        import source from "./View.tsx" with { type: "text" };
        await Bun.file(new URL("./View.tsx", import.meta.url)).text();
        await Bun.build({ entrypoints: ["./View.tsx"] });
        Bun.spawn(["bun", "-e", 'await import("./View")']);`,
      // A page the product loads on demand runs only when a test takes it there.
      "packages/ui/src/server.ts": 'export const serve = async () => (await import("./View")).View;',
      "packages/ui/src/server.test.ts": 'import { serve } from "./server";\nserve;',
      "packages/ui/src/page.behavior.test.tsx": "export const page = <div />;",
      "packages/ui/src/mocked.test.ts": 'mock.module("./View", () => ({ View: 1 }));\nawait import("./middle");',
    }),
  ).toEqual({});
  // A static import of the replaced module is compiled before the replacement runs.
  expect(
    await loadsJsx({ "packages/ui/src/mocked.test.ts": 'import { view } from "./middle";\nmock.module("./View", () => ({}));\nview();' }),
  ).toEqual({
    "packages/ui/src/mocked.test.ts": "packages/ui/src/mocked.test.ts -> packages/ui/src/middle.ts -> packages/ui/src/View.tsx",
  });
});

test("counts a registration only when it runs before the JSX is loaded", async () => {
  const up = "../../..";
  expect(
    await loadsJsx({
      "packages/ui/src/after.test.ts": `${register(up)}const { View } = await import("./View");`,
      "packages/ui/src/hoisted.test.ts": `${register(up)}import { View } from "./View";\nView();`,
      "packages/ui/src/too-early.test.ts": `import { registerSsrTestPlugin } from "${up}/packages/ui/test/ssr-test-plugin";\nawait import("./View");\nregisterSsrTestPlugin({});`,
      "packages/ui/src/setup.ts": register(up),
      "packages/ui/src/imported-setup.test.ts": 'import "./setup";\nawait import("./View");',
      "packages/ui/src/side-effect-first.test.ts": 'import "./setup";\nimport { View } from "./View";\nView();',
      "packages/ui/src/in-order.test.ts": 'await import("./setup");\ntest("a", async () => { await import("./View"); });',
      "packages/ui/src/out-of-order.test.ts": 'test("a", async () => { await import("./View"); await import("./setup"); });',
      "packages/ui/src/server-fixture.ts": `${register(up)}export const start = () => import("./View");`,
      "packages/ui/src/suite-fixture.ts": 'export const { start } = await import("./server-fixture");',
      "packages/ui/src/suite.test.ts":
        'const { start } = await import("./suite-fixture");\ntest("a", () => Promise.all([start(), import("./View")]));',
      "packages/app/bunfig.toml": '[test]\npreload = ["./test/preload.ts"]',
      "packages/app/test/preload.ts": register("../../.."),
      "packages/app/src/preloaded.test.ts": 'import { View } from "@demo/ui";\nView();',
    }),
  ).toEqual({
    "packages/ui/src/hoisted.test.ts": "packages/ui/src/hoisted.test.ts -> packages/ui/src/View.tsx",
    "packages/ui/src/too-early.test.ts": "packages/ui/src/too-early.test.ts -> packages/ui/src/View.tsx",
    "packages/ui/src/out-of-order.test.ts": "packages/ui/src/out-of-order.test.ts -> packages/ui/src/View.tsx",
    "packages/ui/src/side-effect-first.test.ts": "packages/ui/src/side-effect-first.test.ts -> packages/ui/src/View.tsx",
  });
});

test("accepts a registration only where it covers the load at a glance", async () => {
  const up = "../../..";
  const named = `import { beforeAll, beforeEach, describe, test } from "bun:test";\nimport { registerSsrTestPlugin } from "${up}/packages/ui/test/ssr-test-plugin";\n`;
  const load = 'await import("./View")';
  const inTest = `test("a", async () => { ${load}; });`;
  const hook = "beforeAll(() => { registerSsrTestPlugin({}); });";
  const reported = {
    "each-then-all": `beforeEach(() => { registerSsrTestPlugin({}); });\nbeforeAll(async () => { ${load}; });`,
    "each-then-nested": `beforeEach(() => { registerSsrTestPlugin({}); });\ndescribe("d", () => { beforeAll(async () => { ${load}; }); });`,
    "hook-in-if": `if (process.env.X) { ${hook} }\n${inTest}`,
    "hook-in-bare-if": `if (process.env.X) ${hook}\n${inTest}`,
    hoisted: `await load();\nregisterSsrTestPlugin({});\nasync function load() { return ${load.slice(6)}; }`,
    "not-awaited-helper": `import { late } from "./setups-fixture";\nlate();\n${load};`,
    "not-awaited-import": `import("./setup");\n${load};`,
    "early-return": `import { maybe } from "./setups-fixture";\nmaybe();\n${load};`,
    "in-try": `try { JSON.parse("{"); registerSsrTestPlugin({}); } catch {}\n${load};`,
    "static-sibling": 'import "./slow-setup";\nimport "./loads-at-top";',
    "named-like-a-test": `${hook}\nawait loadForTest(() => import("./View"));`,
    "in-test": `test("a", async () => { registerSsrTestPlugin({}); ${load}; });`,
    query: 'await import("./View.tsx?fresh");',
  };
  const accepted = {
    hooks: `${hook}\nbeforeAll(async () => { ${load}; });\nbeforeEach(async () => { ${load}; });\n${inTest}\ntest.skipIf(true)("b", async () => { ${load}; });`,
    each: `beforeEach(() => { registerSsrTestPlugin({}); });\n${inTest}`,
    helper: `import { late, plain } from "./setups-fixture";\nplain();\n${load};`,
    awaited: `import { late } from "./setups-fixture";\nawait late();\n${load};`,
    "mock-first": 'test("a", async () => { mock.module("./View", () => ({})); await import("./middle"); });',
  };
  const files = Object.entries({ ...reported, ...accepted }).map(([name, source]) => [
    `packages/ui/src/${name}.test.ts`,
    `${named}${source}`,
  ]);
  const findings = await loadsJsx({
    ...Object.fromEntries(files),
    "packages/ui/src/setup.ts": register(up),
    "packages/ui/src/slow-setup.ts": `await Bun.sleep(1);\n${register(up)}`,
    "packages/ui/src/loads-at-top.ts": load,
    "packages/ui/src/setups-fixture.ts": `${named}
      export const late = async () => { await Bun.sleep(1); registerSsrTestPlugin({}); };
      export function plain() { const options = {}; String(options); registerSsrTestPlugin(options); }
      export function maybe() { if (!process.env.X) return; registerSsrTestPlugin({}); }`,
  });
  expect(Object.keys(findings).sort()).toEqual(
    Object.keys(reported)
      .map((name) => `packages/ui/src/${name}.test.ts`)
      .sort(),
  );
});

test("a test that an integration runner starts elsewhere gets only the preloads the runner names", async () => {
  const files = (runner: string) => ({
    "packages/app/package.json": JSON.stringify({
      name: "@demo/app",
      scripts: { "test:integration": "bun scripts/integration.ts", "test:integration:list": "bun scripts/integration.ts --list" },
    }),
    "packages/app/bunfig.toml": '[test]\npreload = ["./test/solid-ssr-preload.ts"]',
    "packages/app/test/solid-ssr-preload.ts": register("../../.."),
    "packages/app/scripts/integration.ts": runner,
    "packages/app/src/files.integration.test.ts":
      'import "../../../scripts/fixtures/test-infra";\nimport { View } from "@demo/ui";\nView();',
    "packages/app/src/files.test.ts": 'import { View } from "@demo/ui";\nView();',
  });
  expect(Object.keys(await loadsJsx(files('Bun.spawn(["bun", "test"]);')))).toEqual(["packages/app/src/files.integration.test.ts"]);
  expect(await loadsJsx(files('Bun.spawn(["bun", "test", "--preload", "test/solid-ssr-preload.ts"]);'))).toEqual({});
});

test("gives a wrong test the same finding whichever test file is read before it", async () => {
  const up = "../../..";
  const right = 'import "./setup";\nimport { load } from "./a-fixture";\ntest("a", () => load());';
  const wrong = 'import { open } from "./b-fixture";\ntest("a", () => open());';
  // The two helpers import each other, so one of them is always met while the other is being worked out.
  const files = {
    "packages/ui/src/setup.ts": register(up),
    "packages/ui/src/a-fixture.ts":
      'import { b } from "./b-fixture";\nexport const load = () => import("./View");\nexport const a = () => b;',
    "packages/ui/src/b-fixture.ts": 'import { load } from "./a-fixture";\nexport const b = 1;\nexport const open = () => load();',
  };
  for (const [first, second] of [
    ["1", "2"],
    ["2", "1"],
  ]) {
    const findings = await loadsJsx({
      ...files,
      [`packages/ui/src/${first}.test.ts`]: right,
      [`packages/ui/src/${second}.test.ts`]: wrong,
    });
    expect(Object.keys(findings)).toEqual([`packages/ui/src/${second}.test.ts`]);
  }
});

test("judges no module more often when a test replaces one", async () => {
  // Two modules on each of 24 levels, each importing both of the next one: 16 million paths, 50 files.
  const levels = 24;
  const level = (index: number) => `import "./l${index}a";\nimport "./l${index}b";\nexport const load = () => import("./other");`;
  const modules = Array.from({ length: levels }, (_, index) =>
    ["a", "b"].map((side) => [`packages/ui/src/l${index}${side}.ts`, level(index + 1)]),
  ).flat();
  const judged = async (replacement: string) => {
    const root = await repository({
      ...Object.fromEntries(modules),
      [`packages/ui/src/l${levels}a.ts`]: 'export const load = () => import("./View");',
      [`packages/ui/src/l${levels}b.ts`]: "export const other = 1;",
      "packages/ui/src/other.ts": "export const other = 1;",
      "packages/ui/src/replaced.test.ts": `${replacement}\nawait import("./l0a");`,
    });
    let count = 0;
    const graph = testGraph(
      root,
      (file) => file.endsWith(".test.ts"),
      () => count++,
    );
    const findings = graph([join(root, "packages/ui/src/replaced.test.ts")]);
    await rm(root, { recursive: true, force: true });
    return { findings, count };
  };
  const plain = await judged("");
  expect(plain.findings).toEqual([]);
  expect(plain.count).toBeLessThanOrEqual(modules.length + 3);
  expect(await judged('mock.module("./other", () => ({}));')).toEqual(plain);
});
