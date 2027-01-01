import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { slowTestMs } from "../../packages/ui/test/browser-budget";
import { workspaceRoot } from "../workspace";
import { launcher, limitMs, probes, rule, startTests, takesMs, testStarts } from "./browser-test-limit";

// Each test starts Bun a few times. That takes seconds on a busy machine and has nothing to do with what is checked.
const startsBun = 60_000;
const ui = join(workspaceRoot, "packages/ui");
const starts = [
  ["without --isolate", ["bun", "test"]],
  ["with --isolate", ["bun", "test", "--isolate"]],
] as const;

const file = (body: string, imports = `import { launchBrowser } from ${JSON.stringify(launcher)};\nvoid launchBrowser;`) =>
  `import { beforeAll, setDefaultTimeout, test } from "bun:test";\n${imports}\nconst takes = () => Bun.sleep(${takesMs});\n${body}\n`;

const withRoot = async <T>(files: Record<string, string>, use: (root: string) => Promise<T>): Promise<T> => {
  const root = mkdtempSync(join(tmpdir(), "cloud-browser-test-limit-"));
  try {
    for (const [path, source] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), source);
    }
    return await use(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

test("a browser test and an integration file have 30 s, from one number", () => {
  expect(slowTestMs).toBe(30_000);
});

for (const [how, command] of starts) {
  test(
    `${how}, browser files get the limit and the files before, between and after them keep 5 s`,
    async () => {
      const { failed, passed, output } = await startTests({ cwd: ui, command: [...command], env: {} }, probes);
      expect({ failed, passed }, output).toEqual({
        failed: ["browser, first", "browser, later", "browser, through a helper"],
        passed: 3,
      });
    },
    startsBun,
  );

  test(
    `${how}, a limit in a test, a hook or a file wins, and a hook without one gets the limit too`,
    async () => {
      const { failed, passed, output } = await startTests(
        { cwd: ui, command: [...command], env: {} },
        {
          "1.test.ts": file(`test("first", () => {});`),
          "2.test.ts": file(`test("shorter", takes, ${limitMs / 2});\ntest("longer", takes, ${takesMs * 10});\ntest("none", takes);`),
          "3.test.ts": file(`setDefaultTimeout(${takesMs * 10});\ntest("limit of the file", takes);`),
          "4.test.ts": file(`beforeAll(takes, ${takesMs * 10});\ntest("after a hook with a longer limit", () => {});`),
          "5.test.ts": file(`beforeAll(takes);\ntest("after a hook without a limit", () => {});`),
          "6.test.ts": file(`beforeAll(takes);\ntest("after a hook without a browser", takes);`, ""),
        },
      );
      expect(output).toContain(`timed out after ${limitMs / 2}ms`);
      expect(output).toContain(`timed out after ${limitMs}ms`);
      expect({ failed: failed.filter((name) => name !== "(unnamed)"), passed }, output).toEqual({ failed: ["shorter", "none"], passed: 5 });
      expect(failed, output).toContain("(unnamed)");
    },
    startsBun,
  );

  test(
    `${how}, only a file that really takes launchBrowser() is a browser test`,
    async () => {
      const { failed, passed, output } = await startTests(
        { cwd: ui, command: [...command], env: {} },
        {
          "1.test.ts": file(`test("first", () => {});`),
          "2.test.ts": file(`test("a type", takes);`, `import type { launchBrowser } from ${JSON.stringify(launcher)};`),
          "3.test.ts": file(`test("words", takes);`, `// import { launchBrowser } from ${JSON.stringify(launcher)};`),
          "4.test.ts": file(
            `test("another helper", takes);`,
            `import { touchTargetMin } from ${JSON.stringify(launcher)};\nvoid touchTargetMin;`,
          ),
        },
      );
      expect({ failed, passed }, output).toEqual({ failed: [], passed: 4 });
    },
    startsBun,
  );

  test(
    `${how}, a path of a plugin without a file breaks no test file, and a browser behind a plugin still counts`,
    async () => {
      // Like the plugin for islands: it takes the folder of the importing file, and because it loads such files too, Bun gives
      // a path of it back without a look whether the file is there.
      const plugins = `import { dirname, resolve } from "node:path";
Bun.plugin({
  name: "files of its own",
  setup(build) {
    build.onResolve({ filter: /\\.island$/ }, ({ path, importer }) => ({ path: resolve(dirname(importer), path).replace(".island", ".ts") }));
    build.onLoad({ filter: /gone\\.ts$/ }, () => ({ contents: "", loader: "ts" }));
  },
});
`;
      await withRoot({ "plugins.ts": plugins }, async (root) => {
        const { failed, passed, output } = await startTests(
          { cwd: ui, command: [...command, "--preload", join(root, "plugins.ts")], env: {} },
          {
            "1.test.ts": file(`test("first", () => {});`),
            "2.test.ts": file(`test("no file", takes);\nexport const later = () => import("./gone.island");`, ""),
            "3.test.ts": file(`test("an island", takes);`, `import { launchBrowser } from "./helper.island";\nvoid launchBrowser;`),
          },
        );
        expect({ failed, passed }, output).toEqual({ failed: ["an island"], passed: 2 });
        expect(output).not.toContain("error between tests");
      });
    },
    startsBun,
  );

  test(
    `${how}, a test that never ends turns red at the limit, with its name, and the next one runs`,
    async () => {
      const { failed, passed, output } = await startTests(
        { cwd: ui, command: [...command], env: {} },
        {
          "1.test.ts": file(`test("first", () => {});`),
          "2.test.ts": file(`test("a test that never ends", () => new Promise(() => {}));\ntest("the next one", () => {});`),
        },
      );
      expect({ failed, passed }, output).toEqual({ failed: ["a test that never ends"], passed: 2 });
      expect(output).toContain(`timed out after ${limitMs}ms`);
    },
    startsBun,
  );

  test(
    `${how}, a run that is stopped names the test that was still running`,
    async () => {
      const files = {
        "1.test.ts": file(`test("first", () => {});`),
        "2.test.ts": file(`test("the slow one", () => { console.error("now it runs"); return new Promise(() => {}); }, ${startsBun});`),
      };
      await withRoot(files, async (root) => {
        const child = Bun.spawn([process.execPath, ...command.slice(1), ...Object.keys(files).map((name) => join(root, name))], {
          cwd: ui,
          env: { ...process.env, BUN_OPTIONS: "--no-env-file" },
          stdin: "ignore",
          stdout: "ignore",
          stderr: "pipe",
        });
        try {
          let output = "";
          const decoder = new TextDecoder();
          for await (const chunk of child.stderr) {
            const before = output.includes("now it runs");
            output += decoder.decode(chunk, { stream: true });
            if (!before && output.includes("now it runs")) child.kill("SIGTERM");
          }
          expect(await child.exited, output).not.toBe(0);
          expect(output).toContain("The run was stopped (SIGTERM) while this test was still running.");
          expect(output).toMatch(/^\(fail\) the slow one /m);
        } finally {
          child.kill("SIGKILL");
        }
      });
    },
    startsBun,
  );
}

test(
  "names each way of starting tests in which a browser test or a test without a browser has another limit",
  async () => {
    // Written in parts: the runner takes a test file with this path in it for an integration test.
    const infra = ["scripts", "fixtures", "test-infra.ts"].join("/");
    const launched = { name: "launched", scripts: { test: "bun run build && bun test --path-ignore-patterns '**/old/**' src" } };
    const raised = { name: "raised", scripts: { test: "bun test --timeout 30000 src" } };
    const part = { name: "part", scripts: { test: "bun test src", "test:part:x": "bun test --timeout=30000 src" } };
    const lowered = { name: "lowered", scripts: { test: "bun test --timeout 2000 src" } };
    const preloaded = { name: "preloaded", scripts: { test: "bun test --preload ./raise.ts src" } };
    const own = { name: "own", scripts: { "test:part:rest": "bun test --preload ./test/preload.ts src" } };
    const files = {
      "package.json": JSON.stringify({ workspaces: { packages: ["packages/*"] } }),
      "packages/launched/package.json": JSON.stringify(launched),
      "packages/own/package.json": JSON.stringify(own),
      "packages/raised/package.json": JSON.stringify(raised),
      "packages/part/package.json": JSON.stringify(part),
      "packages/lowered/package.json": JSON.stringify(lowered),
      "packages/preloaded/package.json": JSON.stringify(preloaded),
      "packages/preloaded/raise.ts": 'import { setDefaultTimeout } from "bun:test";\nsetDefaultTimeout(30_000);',
      // The runner starts these two with 30 s on purpose, so they give no finding.
      "packages/launched/src/a.browser.test.ts": `import { launchBrowser } from ${JSON.stringify(launcher)};`,
      "packages/launched/src/a.integration.test.ts": `import "../../../${infra}";`,
      // Bun asks no further listener once one has answered, so the one of the launcher never hears of the test files.
      "packages/own/test/preload.ts":
        'Bun.plugin({ name: "own", setup: (build) => void build.onResolve({ filter: /\\.test\\.ts$/ }, ({ path }) => ({ path })) });',
      [infra]: "",
      "tests/.gitkeep": "",
    };
    const found = await withRoot(files, (root) => rule.run({ workspaceRoot: root, fix: false, flags: new Set() }));
    const other = "only a test that is slow for a reason names a longer limit, and it does so itself";
    expect(found.map(({ message }) => message).sort()).toEqual([
      `test of packages/lowered: a test without a browser has 2000 ms instead of Bun's 5 s; ${other}`,
      `test of packages/preloaded: a test without a browser has more than Bun's 5 s; ${other}`,
      `test of packages/raised: a test without a browser has more than Bun's 5 s; ${other}`,
      "test:part:rest of packages/own: a test that starts a browser does not get its 30 s from packages/ui/test/browser-test-limit.ts (browser, later; browser, through a helper)",
      `test:part:x of packages/part: a test without a browser has more than Bun's 5 s; ${other}`,
    ]);
  },
  startsBun,
);

test("reads the starts of a package script", () => {
  expect(
    testStarts(
      "bun run --cwd ../ui build && KEY=value bun --cwd=../.. test --isolate --preload './a b.ts' --path-ignore-patterns 'x/**' src",
    ),
  ).toEqual([{ command: ["bun", "--cwd=../..", "test", "--isolate", "--preload", "./a b.ts"], env: { KEY: "value" } }]);
  expect(testStarts("bun test test/unit && bun test --conditions=browser ./test").map(({ command }) => command)).toEqual([
    ["bun", "test"],
    ["bun", "test", "--conditions=browser"],
  ]);
  // It starts Bun in a file of its own, which gets the probe as its files.
  expect(testStarts("bun run scripts/test.ts")).toEqual([{ command: ["bun", "run", "scripts/test.ts"], env: {} }]);
});
