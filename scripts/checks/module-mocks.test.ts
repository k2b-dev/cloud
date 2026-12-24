import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { importTimeSpy, rule } from "./module-mocks";

const initializationMock = [
  'const limiter = spyOn(server, "rateLimit").mockReturnValue(noLimit);',
  'const { routes } = await import("./routes");',
  "limiter.mockRestore();",
].join("\n");

test("recognizes restored import-time spies without treating request-time spies as module replacements", () => {
  expect(importTimeSpy(initializationMock)).toBe(0);
  expect(importTimeSpy(initializationMock.replace("limiter.mockRestore();", "afterAll(() => limiter.mockRestore());"))).toBe(-1);
  expect(importTimeSpy(initializationMock.replace('await import("./routes")', "existingRoutes"))).toBe(-1);
  expect(importTimeSpy(initializationMock.replace("limiter.mockRestore();", "other.mockRestore();"))).toBe(-1);
  expect(
    importTimeSpy(
      initializationMock
        .split("\n")
        .map((line) => `  ${line}`)
        .join("\n"),
    ),
  ).toBe(-1);
});

const findings = async (script?: string, routesSource = "", helpers: Record<string, string> = {}) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-module-mocks-"));
  try {
    for (const dir of ["apps/cloud/services/demo/src", "scripts", "tests"]) await mkdir(join(root, dir), { recursive: true });
    const files = {
      "package.json": JSON.stringify({ workspaces: { packages: ["apps/cloud/services/demo"] } }),
      "apps/cloud/services/demo/package.json": JSON.stringify({ name: "demo", scripts: script ? { test: script } : {} }),
      "apps/cloud/services/demo/src/routes.test.ts": routesSource,
      "apps/cloud/services/demo/src/replacement.test.ts": 'mock.module("./service", () => ({}));',
      "apps/cloud/services/demo/src/dom.behavior.test.ts": initializationMock,
      ...Object.fromEntries(Object.entries(helpers).map(([name, text]) => [`apps/cloud/services/demo/src/${name}`, text])),
    };
    for (const [path, source] of Object.entries(files)) await writeFile(join(root, path), source);
    return (await rule.run({ workspaceRoot: root, fix: false, flags: new Set() }))
      .map((finding) => ({
        file: relative(root, finding.file!),
        line: finding.line,
      }))
      .sort((a, b) => a.file.localeCompare(b.file));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test.each([undefined, "bun test"])("rejects module replacements in a shared suite (%s)", async (script) => {
  expect(await findings(script)).toEqual([{ file: "apps/cloud/services/demo/src/replacement.test.ts", line: 1 }]);
});

test.each([undefined, "bun test"])("also rejects import-time spies in a shared suite (%s)", async (script) => {
  expect(await findings(script, initializationMock)).toEqual([
    { file: "apps/cloud/services/demo/src/replacement.test.ts", line: 1 },
    { file: "apps/cloud/services/demo/src/routes.test.ts", line: 1 },
  ]);
});

test("accepts package isolation and the runner's isolated behavior suite", async () => {
  expect(await findings("bun test --isolate", initializationMock)).toEqual([]);
});

test("rejects nested module replacements in test helpers regardless of indentation", async () => {
  expect(
    await findings(undefined, 'import "./trace"; import "./trace.test-fixture";', {
      "trace.ts": 'export const install = () => { mock.module("node:fs/promises", () => ({})); };',
      "trace.test-fixture.ts": 'export const cleanup = () => {\n  mock.module("node:fs/promises", () => ({}));\n};',
    }),
  ).toEqual([
    { file: "apps/cloud/services/demo/src/replacement.test.ts", line: 1 },
    { file: "apps/cloud/services/demo/src/trace.test-fixture.ts", line: 2 },
    { file: "apps/cloud/services/demo/src/trace.ts", line: 1 },
  ]);
});

test("allows explicit child branches while rejecting a mock in the parent branch", async () => {
  const child = 'if (process.env.DEMO_CHILD !== "1") { console.log("parent"); } else { mock.module("./x", () => ({})); }';
  const helper = 'if (process.env.DEMO_CHILD === "1") { mock.module("./x", () => ({})); }';
  const parent = 'if (process.env.DEMO_CHILD !== "1") { mock.module("./x", () => ({})); }';
  expect(
    await findings(undefined, 'import "./child.test-fixture"; import "./parent.test-fixture";\n' + child, {
      "child.test-fixture.ts": helper,
      "parent.test-fixture.ts": parent,
    }),
  ).toEqual([
    { file: "apps/cloud/services/demo/src/parent.test-fixture.ts", line: 1 },
    { file: "apps/cloud/services/demo/src/replacement.test.ts", line: 1 },
  ]);
});

test("does not mistake standalone children or isolated behavior helpers for shared imports", async () => {
  expect(
    await findings(undefined, "", {
      "standalone.test-fixture.ts": 'mock.module("./x", () => ({}));',
      "browser-helper.ts": 'export const install=()=>{mock.module("./x", () => ({}));};',
      "dom.behavior.test.ts": 'import "./browser-helper";',
    }),
  ).toEqual([{ file: "apps/cloud/services/demo/src/replacement.test.ts", line: 1 }]);
});

test("follows transitive helper imports once, including cycles", async () => {
  expect(
    await findings(undefined, 'import "./first"; import "./second";', {
      "first.ts": 'import "./second";',
      "second.ts": 'import "./first"; import "./binding.test-fixture";',
      "binding.test-fixture.ts": 'export const install=()=>{mock.module("./x", () => ({}));};',
    }),
  ).toEqual([
    { file: "apps/cloud/services/demo/src/binding.test-fixture.ts", line: 1 },
    { file: "apps/cloud/services/demo/src/replacement.test.ts", line: 1 },
  ]);
});

test("does not treat quoted examples or comments as module replacements", async () => {
  expect(await findings(undefined, 'const example = `mock.module("./x", () => ({}));`; // mock.module("x")')).toEqual([
    { file: "apps/cloud/services/demo/src/replacement.test.ts", line: 1 },
  ]);
});

test.each([
  'import { mock as m } from "bun:test"; m.module("./x", () => ({}));',
  'import * as ns from "bun:test"; ns.mock.module("./x", () => ({}));',
  'import * as ns from "bun:test"; const native = { ...ns }; native.mock.module("./x", () => ({}));',
])("resolves Bun mock bindings in imported helpers (%s)", async (source) => {
  expect(await findings(undefined, 'import "./alias";', { "alias.ts": source })).toEqual([
    { file: "apps/cloud/services/demo/src/alias.ts", line: 1 },
    { file: "apps/cloud/services/demo/src/replacement.test.ts", line: 1 },
  ]);
});

test("explicit bunfig preloads and their imports own process-wide replacements", async () => {
  expect(
    await findings(undefined, 'import "./bootstrap-helper";', {
      "../bunfig.toml": '[test]\npreload = ["./src/bootstrap.ts"]',
      "bootstrap.ts": 'import "./bootstrap-helper";',
      "bootstrap-helper.ts": 'import { mock } from "bun:test"; mock.module("./x", () => ({}));',
    }),
  ).toEqual([{ file: "apps/cloud/services/demo/src/replacement.test.ts", line: 1 }]);
});
