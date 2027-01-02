import { expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import {
  changedWorkspaces,
  fullSelection,
  fullShards,
  measuredShardCount,
  selectionFor,
  selectTests,
  shardsFor,
  testRunnerFiles,
  testShardCounts,
} from "./affected-workspaces";
import { criticalGlobs } from "./review-lock";
import {
  discoverTestSuites,
  integrationImport,
  keptSuites,
  leadsTo,
  listTestFiles,
  namedPaths,
  parseArgs,
  planShards,
  selectSuites,
  shardTargetMinutes,
  suiteTestFiles,
  type TestSuite,
  textEditor,
} from "./run-tests";
import committedWeights from "./test-weights.json";
import { workspacePackages, workspaceRoot } from "./workspace";

const dirs = workspacePackages();
/** Also the list of main, unless a test gives another one. */
const factory = readFileSync(join(workspaceRoot, "factory.json"), "utf8");
const critical = criticalGlobs(factory, "factory.json");
const select = (...changed: string[]) => changedWorkspaces(changed, dirs, critical);
const [unit, webkit, integration] = await Promise.all([
  discoverTestSuites(workspaceRoot),
  discoverTestSuites(workspaceRoot, { integration: false, browser: true }),
  discoverTestSuites(workspaceRoot, { integration: true, exclude: "grids" }),
]);
const discovered = { unit, webkit, integration };
const fullCounts = await testShardCounts();
// Repository discovery reads thousands of files; prepare it outside a test's 5 s deadline.
const [docsSelection, weatherSelection, emptySelection] = await Promise.all([
  selectTests("pull_request", ["apps/cloud/docs/docs/en/x.md"], factory),
  selectTests("pull_request", ["apps/cloud/services/weather/src/x.ts"], factory),
  selectTests("pull_request", [".changeset/quiet-name.md"], factory),
]);
const selectedSuites = (kind: keyof typeof discovered, workspaces: string[]) =>
  selectSuites(discovered[kind], { integration: kind === "integration", workspaces }, workspaceRoot);
// What a change to the text editor alone runs. It reads the sources of every test, so it stays outside the deadline too.
const editorSuites = {
  unit: selectedSuites("unit", [textEditor.dir]),
  webkit: selectedSuites("webkit", [textEditor.dir]),
  integration: selectedSuites("integration", [textEditor.dir]),
};

test("a change selects the workspaces that own the changed files and nothing that depends on them", () => {
  // Nearly every other workspace uses these two.
  expect(select("packages/ui/src/v2/button.tsx")).toEqual(["packages/ui"]);
  expect(select("packages/cloud/src/styles/global.css")).toEqual(["packages/cloud"]);
  // An application, and a package with few users.
  expect(select("apps/cloud/services/weather/src/index.ts")).toEqual(["apps/cloud/services/weather"]);
  expect(select("packages/luma/src/index.ts")).toEqual(["packages/luma"]);
  expect(select("packages/ui/src/v2/button.tsx", "apps/cloud/services/mail/README.md", "packages/ui/package.json")).toEqual([
    "apps/cloud/services/mail",
    "packages/ui",
  ]);
  // Tests of Cloud read these pages. The full set in the merge queue covers such a reader.
  expect(select("apps/cloud/docs/docs/en/platform/code-sdk.md")).toEqual(["apps/cloud/docs"]);
  // The project below tests/ is a workspace of its own.
  expect(select("tests/fixtures/ui-ssr/src/page.tsx")).toEqual(["tests/fixtures/ui-ssr"]);
});

test("a file outside every workspace selects the full set, whatever else changed", () => {
  for (const file of [
    "scripts/run-tests.ts",
    "scripts/fixtures/test-infra.ts",
    "scripts/test-weights.json",
    "scripts/README.md",
    "bun.lock",
    "package.json",
    "tsconfig.base.json",
    "biome.json",
    "README.md",
    "a file nobody named.txt",
    ".github/workflows/ci.yml",
    ".github/README.md",
    "tests/a.test.ts",
    "tests/fixtures/app-color.ts",
    "patches/x.patch",
    "skills/cloud-cli/references/new.md",
    // apps/cloud has a manifest, but its deployment files belong to every service.
    "apps/cloud/Dockerfile",
    "apps/cloud/compose.yml",
    "apps/cloud/deploy/seccomp.json",
    // A folder without the slash, a folder with a similar name, and one that only looks the same.
    "apps/cloud/services/weather",
    "apps/cloud/services/weather2/src/x.ts",
    " packages/ui/src/x.ts",
  ])
    expect({ file, selected: select("apps/cloud/services/weather/src/x.ts", file) }).toEqual({ file, selected: "all" });
});

test("a critical path selects the full set, also inside a workspace that would select only itself", () => {
  for (const file of [
    "factory.json",
    "packages/cloud/src/access/x.ts",
    "packages/ui/AGENTS.md",
    "apps/cloud/services/mail/src/schema.sql",
    "apps/cloud/services/weather/src/migrate.ts",
    "apps/cloud/services/gateway/src/x.ts",
  ])
    expect({ file, selected: select(file) }).toEqual({ file, selected: "all" });
  expect(select("apps/cloud/services/mail/src/schema.sql.md")).toEqual(["apps/cloud/services/mail"]);
  const more = criticalGlobs('{"critical":["apps/cloud/services/weather/src/forecast/**"]}', "factory.json");
  expect(changedWorkspaces(["apps/cloud/services/weather/src/forecast/a b/ü.ts"], dirs, more)).toBe("all");
  expect(changedWorkspaces(["apps/cloud/services/weather/src/x.ts"], dirs, more)).toEqual(["apps/cloud/services/weather"]);
});

test("the helpers that run the tests of every workspace select the full set, with every file they import by path", () => {
  const seen = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const code = readFileSync(join(workspaceRoot, file), "utf8");
    for (const { path } of new Bun.Transpiler({ loader: file.endsWith("x") ? "tsx" : "ts" }).scanImports(code)) {
      if (path.startsWith(".")) visit(relative(workspaceRoot, Bun.resolveSync(path, join(workspaceRoot, dirname(file)))));
      else if (path.startsWith("@k2b/")) packages.add(path);
    }
  };
  for (const name of ["browser.ts", "browser-warmup.ts", "dom.ts", "ssr-test-plugin.ts", "solid-dom-preload.ts", "solid-ssr-preload.ts"])
    visit(`packages/ui/test/${name}`);
  expect([...seen].filter((file) => !testRunnerFiles.match(file))).toEqual([]);
  // The walk leaves the folder: these two decide how the tests of every workspace wait and clean up.
  for (const file of [
    "packages/ui/test/wait-guard.ts",
    "packages/ui/src/v2/testing/settled.ts",
    "packages/ui/src/internal/pending-loads.ts",
  ]) {
    expect(seen).toContain(file);
    expect({ file, selected: select(file) }).toEqual({ file, selected: "all" });
  }
  // A package that a helper imports by its name is a dependency, which selects nothing.
  expect([...packages]).toEqual(["@k2b/ssr"]);
  // A test of @k2b/ui, its page and the rest of the source are no helpers.
  expect(select("packages/ui/test/browser.browser.test.ts", "packages/ui/test/v2-nav.demo.tsx")).toEqual(["packages/ui"]);
  expect(select("packages/ui/src/v2/testing/index.ts", "packages/ui/src/internal/x.ts")).toEqual(["packages/ui"]);
});

test("names keep their spaces and umlauts, and only the release entry of a change selects nothing", () => {
  expect(select("apps/cloud/services/weather/src/größte Höhe.ts")).toEqual(["apps/cloud/services/weather"]);
  expect(select(".changeset/quiet-name.md")).toEqual([]);
  expect(select(".changeset/quiet-name.md", "packages/ui/src/x.ts", "")).toEqual(["packages/ui"]);
  for (const file of [".changeset/config.json", ".changeset/deep/name.md", ".changeset/name.md "]) expect(select(file)).toBe("all");
  // A pull request that seems to change nothing says nothing about what to leave out.
  expect(select()).toBe("all");
  expect(select("")).toBe("all");
});

test("a moved file selects both workspaces, and the files of a deleted workspace select the full set", () => {
  expect(select("packages/ui/src/x.ts", "apps/cloud/services/mail/src/x.ts")).toEqual(["apps/cloud/services/mail", "packages/ui"]);
  const deleted = "apps/cloud/services/weather";
  const left = dirs.filter((dir) => dir !== deleted);
  expect(changedWorkspaces([`${deleted}/package.json`, `${deleted}/src/x.ts`], left, critical)).toBe("all");
});

test("more files than GitHub lists for a pull request are all read", () => {
  const many = Array.from({ length: 4000 }, (_, index) => `packages/ui/src/file-${index}.ts`);
  expect(select(...many)).toEqual(["packages/ui"]);
  expect(select(...many, "packages/cloud/src/access/x.ts")).toBe("all");
});

test("each kept suite exists, belongs to another workspace, and runs with the workspace that names it", () => {
  const suites = [...unit, ...webkit, ...integration];
  for (const [dir, names] of Object.entries(keptSuites)) {
    expect(dirs).toContain(dir);
    for (const name of names) {
      const suite = suites.find((candidate) => candidate.name === name);
      expect({ name, found: suite !== undefined, own: suite?.cwd === join(workspaceRoot, dir) }).toEqual({ name, found: true, own: false });
      const selected = Object.values(discovered).flatMap((list) =>
        selectSuites(list, { integration: false, workspaces: [dir] }, workspaceRoot).map((item) => item.name),
      );
      expect(selected).toContain(name);
      const without = Object.values(discovered).flatMap((list) =>
        selectSuites(list, { integration: false, workspaces: ["packages/luma"] }, workspaceRoot).map((item) => item.name),
      );
      expect(without).not.toContain(name);
    }
  }
});

test("a change to the text editor alone selects its own tests and those that show it, not the rest of @k2b/ui", () => {
  const files = [
    "packages/ui/src/text-editor/table.ts",
    "packages/ui/src/styles/text-editor.css",
    "packages/ui/test/text-editor-x.fixture.ts",
  ];
  expect(select(...files)).toEqual([textEditor.dir]);
  // Every other file selects the package, also one that the editor uses, one beside it and the entry of the editor.
  for (const file of [
    "packages/ui/src/text-editor.ts",
    "packages/ui/src/actions/Button.tsx",
    "packages/ui/src/styles/entry.css",
    "packages/ui/src/styles/text-editor.css.ts",
    "packages/ui/test/table-field.ts",
    "packages/ui/test/deep/text-editor-x.ts",
    "packages/ui/package.json",
  ]) {
    expect({ file, selected: select(file) }).toEqual({ file, selected: ["packages/ui"] });
    expect(select(files[0]!, file)).toEqual(["packages/ui", textEditor.dir]);
  }
  const names = (kind: keyof typeof discovered) => editorSuites[kind].map((suite) => suite.name);
  expect(names("unit")).toContain("@k2b/editor");
  expect(names("unit")).toContain("@k2b/notes-site");
  expect(names("unit")).toContain("@k2b/cloud rest");
  expect(names("unit")).toContain("@k2b/cloud-app-mail components");
  expect(names("webkit")).toContain("@k2b/cloud-app-notebooks src/frontend/[id]/_components/editor/table-moves.browser.test.ts");
  expect(names("integration")).toContain("@k2b/cloud-app-notebooks src/service/table-actions.integration.test.ts");
  // These tests type into the editor and reach it only through other files: a fixture, an island, `@k2b/editor`.
  for (const name of ["@k2b/cloud-app-mail code-v2", "@k2b/cloud-app-mail phone-reply", "@k2b/cloud-app-notebooks graph-comments"])
    expect(names("unit")).toContain(name);
  for (const name of [
    "@k2b/cloud-app-mail src/frontend/mail-v2-compose.browser.test.ts",
    "@k2b/cloud-app-notebooks src/frontend/[id]/_components/comments/comments.browser.test.ts",
    "@k2b/cloud-app-notebooks src/frontend/lib/editor/reading-column.browser.test.ts",
    "@k2b/cloud-app-spaces src/frontend/[id]/_components/workspace/space-screen.browser.test.ts",
    "@k2b/editor src/BubbleMenu.browser.test.ts",
  ])
    expect(names("webkit")).toContain(name);
  // Applications without an editor stay out.
  for (const kind of ["unit", "webkit", "integration"] as const)
    expect(names(kind).filter((name) => /^@k2b\/(?:stdlib|cloud-app-(?:weather|venue|accounts))/.test(name))).toEqual([]);
  // Its shards fit the target, and the runner gets the same suites from the name of the part.
  expect(shardsFor("webkit", editorSuites.webkit).length).toBeLessThan(fullCounts.webkit / 2);
  expect(parseArgs(["--workspaces", textEditor.dir]).workspaces).toEqual([textEditor.dir]);
});

test("the border of the text editor holds: what uses it is selected with it, and what it uses selects its tests", async () => {
  const ui = join(workspaceRoot, "packages/ui");
  const chosen = [...editorSuites.unit, ...editorSuites.webkit].filter(({ cwd }) => cwd === ui);
  // The entry of the editor and the stylesheet that collects all others. A change to them selects the whole package.
  const doors = ["packages/ui/src/text-editor.ts", "packages/ui/src/styles/entry.css"];
  const tests = new Set((await listTestFiles(ui)).map((file) => `packages/ui/${file}`));
  const namedByTests = new Set(
    [...tests].flatMap((file) => namedPaths(join(workspaceRoot, file)).map((path) => path.replace(/\.tsx?$/, ""))),
  );
  const problems: string[] = [];
  let own = 0;
  for (const path of new Bun.Glob("{src,test,scripts,fixture}/**/*.{ts,tsx,css}").scanSync({ cwd: ui, onlyFiles: true })) {
    const file = `packages/ui/${path}`;
    const named = namedPaths(join(ui, path)).map((name) => relative(workspaceRoot, name));
    if (textEditor.files.match(file)) {
      own += 1;
      for (const name of named.filter((name) => !name.startsWith("packages/ui/")))
        problems.push(`${file} uses ${name}. A change there does not run the tests of the editor: import the package by its name instead.`);
      continue;
    }
    const uses =
      textEditor.mention.test(readFileSync(join(ui, path), "utf8")) ||
      named.some((name) => ["", ".ts", ".tsx"].some((end) => textEditor.files.match(name + end) || `${name}${end}` === doors[0]));
    // A test is selected by what it names, and with it a page or helper that it names itself.
    if (
      !uses ||
      doors.includes(file) ||
      tests.has(file) ||
      (/^(?:test|fixture)\//.test(path) && namedByTests.has(join(ui, path.replace(/\.tsx?$/, ""))))
    )
      continue;
    problems.push(
      `${file} uses the text editor, but a change to the editor does not run its tests. Use the editor only in tests, or take the part \`textEditor\` out of scripts/run-tests.ts, so that the editor selects all of packages/ui again.`,
    );
  }
  expect(own).toBeGreaterThan(30);
  expect(problems).toEqual([]);
  // Each test of the editor runs, one with a browser in both engines.
  const run = (suites: TestSuite[]) => new Set(suites.flatMap(suiteTestFiles).map((file) => relative(workspaceRoot, file)));
  const editorTests = [...tests].filter((file) => textEditor.files.match(file));
  expect(editorTests.length).toBeGreaterThan(10);
  const browserTests = editorTests.filter((file) => file.includes(".browser.test."));
  const [runInUnit, runInWebkit] = [run(editorSuites.unit), run(editorSuites.webkit)];
  expect(editorTests.filter((file) => !runInUnit.has(file))).toEqual([]);
  expect(browserTests.filter((file) => !runInWebkit.has(file))).toEqual([]);
  // These hold them, the size limits of the package (`rest`) and the rules for its stylesheets and sources. One more here
  // means that another test of @k2b/ui shows the editor: add it if that is meant.
  expect(
    chosen
      .map(({ name }) => name.slice("@k2b/ui ".length))
      .filter((name) => !name.startsWith("src/text-editor/"))
      .sort(),
  ).toEqual(["behavior", "internal", "rest", "src/v2/unsaved-bar-room.browser.test.ts", "styles-inputs-chat", "v2-unsaved-room"]);
});

test("a change to the text editor runs every browser test that looks for its text in the page", async () => {
  // This reads the page and not the imports, so it also finds a test that `leadsTo` cannot follow to the editor.
  const text = /\[contenteditable|\.cm-(?:content|editor)|\.isContentEditable/;
  const runs = new Set(editorSuites.webkit.flatMap(suiteTestFiles));
  const found: string[] = [];
  // `packages/ui` has other editable elements; the test of the border holds that its tests name the editor.
  for (const dir of dirs.filter((dir) => dir !== "packages/ui"))
    for (const file of await listTestFiles(join(workspaceRoot, dir)))
      if (file.includes(".browser.test.") && text.test(readFileSync(join(workspaceRoot, dir, file), "utf8"))) found.push(join(dir, file));
  expect(found.length).toBeGreaterThan(40);
  const missing = found.filter((file) => !runs.has(join(workspaceRoot, file)));
  expect(
    missing.map(
      (file) => `${file} types into the text editor, but a change to the editor does not run it. Name its page with a whole path.`,
    ),
  ).toEqual([]);
});

test("the way from a test to the text editor goes through every kind of name, and not through types and comments", async () => {
  const root = mkdtempSync(join(tmpdir(), "cloud-leads-to-"));
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ workspaces: { packages: ["packages/*"] } }),
    "packages/app/package.json": JSON.stringify({
      name: "@x/app",
      imports: { "#own": { browser: "./src/a.ts", default: "./src/none.ts" } },
    }),
    "packages/lib/package.json": JSON.stringify({ name: "@x/lib", exports: { ".": "./src/none.ts", "./parts/*": "./src/*.ts" } }),
    "packages/lib/src/deep.ts": 'export * from "./deeper";',
    "packages/lib/src/deeper/index.tsx": 'export { Editor } from "the-editor";',
    "packages/lib/src/none.ts": "export const none = 1;",
    "packages/app/src/a.ts": 'export const load = () => import("@x/lib/parts/deep");',
    "packages/app/src/none.ts": "export const none = 1;",
    // Two files that name each other.
    "packages/app/src/round.ts": 'import "./trip";',
    "packages/app/src/trip.ts": 'import "./round";\nimport "./a";',
  };
  const tests: [string, string, boolean][] = [
    ["direct", 'import "the-editor";', true],
    ["relative", 'import { load } from "../src/a";', true],
    ["alias", 'await import("@/a");', true],
    ["package", 'import { Editor } from "@x/lib/parts/deep";', true],
    ["own", 'import "#own";', true],
    ["round", 'import "../src/round";', true],
    ["beside", 'build(resolve(import.meta.dir, "alias.ts"));', true],
    ["from-the-root", 'build(join(packageRoot, "src/a.ts"));', true],
    ["none", 'import { none } from "@x/lib";\nimport "../src/none";', false],
    ["types", 'import type {\n  Editor,\n} from "../src/a";\nexport type { Other } from "the-editor";', false],
    ["comment", '// The page is in "../src/a".\n/**\n * See "the-editor".\n */', false],
    ["missing", 'import "../src/gone";', false],
  ];
  try {
    for (const [name, text] of tests) files[`packages/app/test/${name}.ts`] = text;
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    const leads = leadsTo(root, /the-editor/);
    // Twice, because the second answer comes from what the first one found out.
    for (const _ of [1, 2])
      expect(tests.map(([name]) => [name, leads(join(root, `packages/app/test/${name}.ts`))])).toEqual(
        tests.map(([name, , answer]) => [name, answer]),
      );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the runner knows which files each unit suite runs, so the text editor misses none", async () => {
  for (const dir of dirs) {
    const cwd = join(workspaceRoot, dir);
    const known = new Set(unit.filter((suite) => suite.cwd === cwd).flatMap(suiteTestFiles));
    const missing = (await listTestFiles(cwd)).filter(
      (file) => !known.has(join(cwd, file)) && !integrationImport.test(readFileSync(join(cwd, file), "utf8")),
    );
    expect({ dir, missing }).toEqual({ dir, missing: [] });
  }
  const suite = (command: string[]): TestSuite => ({ name: "x", cwd: join(workspaceRoot, "packages/ui"), command });
  const files = (command: string[]) => suiteTestFiles(suite(command)).map((file) => relative(join(workspaceRoot, "packages/ui"), file));
  expect(files(["bun", "test", "--preload", "a.ts", "src/x.test.ts"])).toEqual(["src/x.test.ts"]);
  expect(
    files(["bun", "test", "--path-ignore-patterns=src/**", "--path-ignore-patterns=scripts/**", "./test/browser.browser.test.ts"]),
  ).toEqual(["test/browser.browser.test.ts"]);
  // A command that starts its tests in another way may run any of them.
  expect(files(["bun", "scripts/own-runner.ts"]).length).toBe((await listTestFiles(join(workspaceRoot, "packages/ui"))).length);
});

/** What a pull request selects that changes the planned times from `before` to `after`, beside these other files. */
const retime = (before: unknown, after: unknown, others = ["packages/ui/src/v2/button.tsx"], event = "pull_request") => {
  const content = (state: unknown) => (typeof state === "string" ? state : JSON.stringify(state, null, 2));
  return selectionFor(event, [...others, "scripts/test-weights.json"], factory, workspaceRoot, {
    before: content(before),
    after: content(after),
  });
};
const planned = {
  browser: { "@k2b/ui src/a.browser.test.ts": 5, "@k2b/cloud src/a.browser.test.ts": 6 },
  unit: { "@k2b/cloud-app-mail rest": 7, "workspace root scripts": 8 },
  integration: {},
};
const withBrowser = (lines: Record<string, unknown>) => ({ ...planned, browser: { ...planned.browser, ...lines } });

test("each changed line of the planned times counts as a change to the package that it names", () => {
  // A package that the pull request changes anyway: nothing is added.
  expect(retime(planned, withBrowser({ "@k2b/ui src/b.browser.test.ts": 9 }))).toEqual(["packages/ui"]);
  expect(retime(planned, withBrowser({ "@k2b/ui src/a.browser.test.ts": 9 }))).toEqual(["packages/ui"]);
  // Another package: a new line, a changed one, a removed one.
  expect(retime(planned, withBrowser({ "@k2b/cloud src/b.browser.test.ts": 9 }))).toEqual(["packages/cloud", "packages/ui"]);
  expect(retime(planned, withBrowser({ "@k2b/cloud src/a.browser.test.ts": 9 }))).toEqual(["packages/cloud", "packages/ui"]);
  expect(retime(withBrowser({ "@k2b/cloud src/b.browser.test.ts": 9 }), planned)).toEqual(["packages/cloud", "packages/ui"]);
  // Of a renamed line, the old and the new name count; of one that moves to another section, both places.
  const renamed = { ...planned, unit: { "@k2b/cloud-app-chat rest": 7, "workspace root scripts": 8 } };
  expect(retime(planned, renamed)).toEqual(["apps/cloud/services/chat", "apps/cloud/services/mail", "packages/ui"]);
  // The name ends at the first space: one that only begins like another package is that package's own name.
  expect(retime(planned, { ...planned, unit: { ...planned.unit, "@k2b/cloud-docs": 9 } })).toEqual(["apps/cloud/docs", "packages/ui"]);
  // Moved lines and spaces are no change.
  const moved = { integration: {}, unit: planned.unit, browser: Object.fromEntries(Object.entries(planned.browser).toReversed()) };
  expect(retime(planned, JSON.stringify(moved))).toEqual(["packages/ui"]);
  // A release entry is no other file, and a name with a space stays one file.
  expect(retime(planned, withBrowser({ "@k2b/cloud x": 9 }), [".changeset/quiet-name.md", "packages/luma/src/a b.ts"])).toEqual([
    "packages/cloud",
    "packages/luma",
  ]);
});

test("the planned times alone, a line without a package and another structure select the full set", () => {
  const added = withBrowser({ "@k2b/ui src/b.browser.test.ts": 9 });
  const twice = JSON.stringify(added).replace('"@k2b/ui src/b.browser.test.ts":9', '"@k2b/cloud b":1,"@k2b/cloud b":9');
  const all: Record<string, string[] | "all"> = {
    "only this file": retime(planned, added, []),
    "only this file and a release entry": retime(planned, added, [".changeset/quiet-name.md"]),
    "only this file, and nothing differs": retime(planned, planned, []),
    "a file of scripts/": retime(planned, added, ["packages/ui/src/x.ts", "scripts/run-tests.ts"]),
    "a critical path": retime(planned, added, ["apps/cloud/services/mail/src/schema.sql"]),
    "a helper of every test": retime(planned, added, ["packages/ui/test/browser.ts"]),
    "the merge queue": retime(planned, added, ["packages/ui/src/x.ts"], "merge_group"),
    "a line of the root": retime(planned, { ...planned, unit: { ...planned.unit, "workspace root scripts": 9 } }),
    "a package that is gone": retime(withBrowser({ "@k2b/gone src/a.test.ts": 9 }), planned),
    "the beginning of a name": retime(planned, withBrowser({ "@k2b/cl src/a.test.ts": 9 })),
    "the folder of the product": retime(planned, withBrowser({ "@k2b/cloud-product x": 9 })),
    "__proto__ as a line": retime(planned, JSON.stringify(added).replace("@k2b/ui src/b.browser.test.ts", "__proto__")),
    "__proto__ as a section": retime(planned, JSON.stringify(added).replace('"integration"', '"__proto__"')),
    "a section more": retime(planned, { ...planned, nightly: {} }),
    "a section less": retime(planned, { browser: planned.browser, unit: planned.unit }),
    "a renamed section": retime(planned, { browser: planned.browser, unit: planned.unit, nightly: {} }),
    "a section that is a list": retime(planned, { ...planned, integration: [] }),
    "no sections": retime(planned, [planned]),
    "a value that is text": retime(planned, withBrowser({ "@k2b/ui src/b.browser.test.ts": "9" })),
    "a value that is no number before": retime(withBrowser({ "@k2b/ui src/b.browser.test.ts": null }), planned),
    "the same line twice": retime(planned, twice),
    "a line twice that hides another": retime(JSON.stringify(withBrowser({ "@k2b/cloud b": 9 })), twice),
  };
  expect(all).toEqual(Object.fromEntries(Object.keys(all).map((name) => [name, "all"])));
  // The committed file has the structure that is read here.
  const changed = { ...committedWeights, unit: { ...committedWeights.unit, "@k2b/luma": -1 } };
  expect(retime(committedWeights, changed)).toEqual(["packages/luma", "packages/ui"]);
});

const ci = readFileSync(join(workspaceRoot, ".github/workflows/ci.yml"), "utf8");
const changesStep = /^ {6}- id: filter\n[\s\S]*?(?=\n {2}\S|\n {2}#)/m.exec(ci)?.[0] ?? "";

test("a moved file counts at both paths: the changes job's diff lists the deletion and the addition (#4672 review 1)", () => {
  const diff = /changed=\$\((git [^)]* diff [^)]*)\)/.exec(changesStep)?.[1];
  if (!diff) throw new Error("the changes job no longer sets changed=$(git … diff …)");
  const repo = mkdtempSync(join(tmpdir(), "cloud-affected-rename-"));
  const command = (args: string[], input?: string) => {
    const run = Bun.spawnSync(args, {
      cwd: repo,
      env: { ...process.env, BASE: "HEAD^", TARGET: "HEAD" },
      stdin: input === undefined ? undefined : Buffer.from(input),
      stderr: "pipe",
    });
    if (run.exitCode !== 0)
      throw new Error(`${args.join(" ")} failed (exit ${run.exitCode}, signal ${run.signalCode}): ${run.stderr.toString()}`);
    return run.stdout.toString().trim();
  };
  try {
    command(["git", "init", "--bare", "--initial-branch=main", "--template=", "--quiet"]);
    // The contract is a tree diff, not porcelain commits or the working tree. Import both trees in one process,
    // with fixed identities and timestamps, without hooks, signing, an index or commit-time maintenance.
    const content = "export const shared = 'moved from Cloud to Mail';\n".repeat(20);
    command(
      ["git", "fast-import", "--quiet", "--done"],
      [
        "blob",
        "mark :1",
        `data ${Buffer.byteLength(content)}`,
        content,
        "commit refs/heads/main",
        "mark :2",
        "committer t <t@example.test> 946684800 +0000",
        "data 6",
        "before",
        "M 100644 :1 packages/cloud/src/x.ts",
        "",
        "commit refs/heads/main",
        "committer t <t@example.test> 946684801 +0000",
        "data 4",
        "move",
        "from :2",
        "R packages/cloud/src/x.ts apps/cloud/services/mail/src/x.ts",
        "",
        "done",
        "",
      ].join("\n"),
    );
    // The fixture really is a rename: dropping --no-renames from the CI command must lose the old path.
    expect(command(["git", "diff", "--name-only", "--find-renames", "HEAD^", "HEAD"])).toBe("apps/cloud/services/mail/src/x.ts");
    const changed = command(["bash", "-c", diff]).split("\n").filter(Boolean).toSorted();
    expect(changed).toEqual(["apps/cloud/services/mail/src/x.ts", "packages/cloud/src/x.ts"]);
    expect(select(...changed)).toEqual(["apps/cloud/services/mail", "packages/cloud"]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("the PR diff uses its merge base and excludes changes that landed only on the base branch", () => {
  const repo = mkdtempSync(join(tmpdir(), "cloud-affected-base-"));
  const git = (...args: string[]) => {
    const run = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd: repo, stderr: "pipe" });
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
    return run.stdout.toString().trim();
  };
  try {
    git("init", "-q");
    writeFileSync(join(repo, "README.md"), "initial");
    git("add", ".");
    git("commit", "-qm", "initial");
    const ancestor = git("rev-parse", "HEAD");
    writeFileSync(join(repo, "app.ts"), "export const app = true;");
    git("add", ".");
    git("commit", "-qm", "app change");
    const target = git("rev-parse", "HEAD");
    git("checkout", "-qb", "base", ancestor);
    writeFileSync(join(repo, "styles.css"), "body {}");
    git("add", ".");
    git("commit", "-qm", "base changed");
    const mergeBase = /BASE=\$\((git merge-base [^)]*)\)/.exec(changesStep)?.[1];
    const diff = /changed=\$\((git [^)]* diff [^)]*)\)/.exec(changesStep)?.[1];
    if (!mergeBase || !diff) throw new Error("PR selection must compute a merge base before diffing");
    const run = Bun.spawnSync(["bash", "-ec", `BASE=$(${mergeBase})\n${diff}`], {
      cwd: repo,
      env: { ...process.env, BASE: git("rev-parse", "HEAD"), TARGET: target },
    });
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString().trim()).toBe("app.ts");
    expect(changesStep).toContain('if [[ "$EVENT" == "pull_request" ]]; then\n            BASE=$(git merge-base');
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a queue entry with a merge commit is compared with the state right before it, not with an older one", () => {
  const root = mkdtempSync(join(tmpdir(), "cloud-affected-queue-"));
  const run = (cwd: string, args: string[], env: Record<string, string> = {}) => {
    const child = Bun.spawnSync(args, { cwd, env: { ...process.env, ...env }, stderr: "pipe" });
    if (child.exitCode !== 0) throw new Error(`${args.join(" ")} failed (exit ${child.exitCode}): ${child.stderr}`);
    return child.stdout.toString().trim();
  };
  const origin = join(root, "origin");
  const git = (...args: string[]) => run(origin, ["git", "-c", "user.name=t", "-c", "user.email=t@example.test", ...args]);
  const commit = (file: string) => {
    writeFileSync(join(origin, file), file);
    git("add", ".");
    git("commit", "-qm", file);
  };
  try {
    run(root, ["git", "init", "-q", "--initial-branch=main", "origin"]);
    // The step runs its fetch through this script, which every checkout holds.
    cpSync(join(workspaceRoot, ".github/retry.sh"), join(origin, ".github/retry.sh"), { recursive: true });
    commit("start");
    git("branch", "line/next");
    git("branch", "feature");
    commit("main-1");
    commit("main-2");
    // The first entry brings main into the line, the second is a change of several commits that began before it.
    git("checkout", "-qb", "queue-1", "line/next");
    git("merge", "-q", "--no-ff", "-m", "first entry", "main");
    git("checkout", "-q", "feature");
    for (const file of ["feature-1", "feature-2", "feature-3"]) commit(file);
    git("checkout", "-qb", "queue-2", "queue-1");
    git("merge", "-q", "--no-ff", "-m", "second entry", "feature");

    // The step's own commands, from choosing the base to the list of changed files.
    const compare = /if \[\[ "\$EVENT" == "pull_request" \]\]; then[\s\S]*?changed=\$\(git .* diff .*/.exec(changesStep)?.[0];
    if (!compare) throw new Error("the changes job no longer chooses a base and sets changed=$(git … diff …)");
    const changed = (branch: string, base: string, event: string, target: string, depth: string[]) => {
      const clone = `${branch}-${event}`;
      run(root, ["git", "clone", "-q", ...depth, "--branch", branch, `file://${origin}`, clone]);
      const script = `set -euo pipefail\nall() { echo "compared with nothing"; }\n${compare}\nprintf '%s\\n' "$changed"`;
      return run(join(root, clone), ["bash", "-c", script], { BASE: base, EVENT: event, TARGET: target }).split("\n");
    };
    // The checkout of the queue has two commits of each side. GitHub names the entry ahead as the base.
    const queued = (branch: string, base: string) => changed(branch, git("rev-parse", base), "merge_group", "HEAD", ["--depth", "2"]);
    expect(queued("queue-1", "line/next")).toEqual(["main-1", "main-2"]);
    expect(queued("queue-2", "queue-1")).toEqual(["feature-1", "feature-2", "feature-3"]);
    // That short history still shows that the base is part of the head, which the selection asks for a line.
    for (const [branch, base] of [
      ["queue-1", "line/next"],
      ["queue-2", "queue-1"],
    ] as const)
      run(join(root, `${branch}-merge_group`), ["git", "merge-base", "--is-ancestor", git("rev-parse", base), "HEAD"]);
    // The base that GitHub names is also the first parent, which check-changeset.ts gets as HEAD^1.
    expect(git("rev-parse", "queue-2^1")).toBe(git("rev-parse", "queue-1"));
    // The pull request itself is compared with where it began, whatever the line got since.
    const feature = git("rev-parse", "feature");
    expect(changed("queue-2", git("rev-parse", "queue-1"), "pull_request", feature, [])).toEqual(["feature-1", "feature-2", "feature-3"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("only a pull request and the queue of a line select partially; every other event runs the full set (#4672 review 3)", () => {
  const changed = ["apps/cloud/services/mail/src/x.ts"];
  expect(selectionFor("pull_request", changed, factory)).toEqual(["apps/cloud/services/mail"]);
  for (const event of ["merge_group", "workflow_dispatch", "push", "schedule", "pull_request_target", ""])
    expect({ event, selection: selectionFor(event, changed, factory) }).toEqual({ event, selection: "all" });
  // The merge queue of a line selects as a pull request does. GitHub names the branch of the queue in the event.
  const queued = (event: string, queue: string) => selectionFor(event, changed, factory, workspaceRoot, undefined, queue);
  expect(queued("merge_group", "refs/heads/line/next")).toEqual(["apps/cloud/services/mail"]);
  for (const queue of ["refs/heads/main", "refs/heads/line", "refs/heads/feature/line/x", "line/next", ""])
    expect({ queue, selection: queued("merge_group", queue) }).toEqual({ queue, selection: "all" });
  for (const event of ["workflow_dispatch", "push", "schedule"])
    expect({ event, selection: queued(event, "refs/heads/line/next") }).toEqual({ event, selection: "all" });
  // The changes job passes the event and the branch of the queue, and has no other way to a partial selection.
  expect(changesStep).toContain("EVENT: ${{ github.event_name }}");
  expect(changesStep).toContain("QUEUE: ${{ github.event.merge_group.base_ref }}");
  expect(changesStep).toContain('bun scripts/affected-workspaces.ts --event "$EVENT" --queue "$QUEUE" --compare "$BASE" "$TARGET"');
  expect(changesStep.match(/bun scripts\/affected-workspaces\.ts(?! --all)/g)?.length).toBe(1);
});

test("the critical paths of main and of the checkout add up, and a list that cannot be read selects the full set", async () => {
  const root = mkdtempSync(join(tmpdir(), "cloud-affected-factory-"));
  try {
    const files: Record<string, string> = {
      "package.json": JSON.stringify({ workspaces: { packages: ["packages/*"] } }),
      "scripts/README.md": "",
      "tests/README.md": "",
      "packages/a/package.json": JSON.stringify({ name: "@x/a" }),
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    const other = '{"critical":["packages/a/src/access/**"]}';
    const selected = async (main = other) => (await selectTests("pull_request", ["packages/a/src/x.ts"], main, root)).workspaces;
    expect(await selected()).toBe("all");
    for (const content of ["", "{", "null", "[]", "{}", '{"critical":"**"}', '{"critical":[1]}']) {
      writeFileSync(join(root, "factory.json"), content);
      expect({ content, selected: await selected() }).toEqual({ content, selected: "all" });
      writeFileSync(join(root, "factory.json"), other);
      expect({ content, selectedForMain: await selected(content) }).toEqual({ content, selectedForMain: "all" });
    }
    expect(await selected()).toBe("packages/a");
    // Each list counts alone: a line may name more paths than main, and main one that the line does not have yet.
    const own = '{"critical":["packages/a/src/x.ts"]}';
    expect(await selected(own)).toBe("all");
    writeFileSync(join(root, "factory.json"), own);
    expect(await selected()).toBe("all");
    writeFileSync(join(root, "factory.json"), '{"critical":[]}');
    expect(await selected()).toBe("packages/a");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * Runs the whole filter step of the changes job, in a repository whose last commit changes these files, and returns its
 * outputs. A file given by its name is new. The scripts are those of this checkout, so the workspaces and its critical paths are too. `mainFactory` is
 * `factory.json` on main; `null` leaves out that branch.
 */
const changesOutputs = async (
  files: (string | { path: string; before?: string; after: string })[],
  {
    event = "pull_request",
    fullTests = false,
    mainFactory = factory,
    queue = "",
  }: { event?: string; fullTests?: boolean; mainFactory?: string | null; queue?: string } = {},
): Promise<Record<string, string>> => {
  const repo = mkdtempSync(join(tmpdir(), "cloud-affected-step-"));
  try {
    const run = async (args: string[], env: Record<string, string> = {}, input = "") => {
      const child = Bun.spawn(args, {
        cwd: repo,
        env: { ...process.env, ...env },
        stdin: new Blob([input]),
        stdout: "pipe",
        stderr: "pipe",
      });
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      if (code !== 0) throw new Error(`${args.join(" ").slice(0, 80)} failed (exit ${code}): ${stderr}`);
      return stdout.trim();
    };
    await run(["git", "init", "--quiet", "--initial-branch=main", "--template="]);
    const commit = (message: string, body: string[], ref = "refs/heads/main") => [
      `commit ${ref}`,
      "committer t <t@example.test> 946684800 +0000",
      `data ${message.length}`,
      message,
      ...body,
      "",
    ];
    const write = (path: string, content: string) => [
      `M 100644 inline ${JSON.stringify(path)}`,
      `data ${Buffer.byteLength(content)}`,
      content,
    ];
    await run(
      ["git", "fast-import", "--quiet", "--done"],
      {},
      [
        ...commit("before", [
          ...write("start", "x"),
          ...files.flatMap((file) => (typeof file === "string" || file.before === undefined ? [] : write(file.path, file.before))),
        ]),
        ...commit(
          "change",
          files.flatMap((file) => (typeof file === "string" ? write(file, "x") : write(file.path, file.after))),
        ),
        ...(mainFactory === null
          ? []
          : commit(
              "main",
              ["M 100644 inline factory.json", `data ${Buffer.byteLength(mainFactory)}`, mainFactory],
              "refs/remotes/origin/main",
            )),
        "done",
        "",
      ].join("\n"),
    );
    symlinkSync(join(workspaceRoot, "scripts"), join(repo, "scripts"));
    // The queue fetches its base from GitHub; here the commit is there already.
    await mkdir(join(repo, ".github"));
    writeFileSync(join(repo, ".github/retry.sh"), "#!/bin/sh\n", { mode: 0o755 });
    const script = changesStep.slice(changesStep.indexOf("run: |\n") + "run: |\n".length).replace(/^ {10}/gm, "");
    const output = join(repo, "output");
    await run(["bash", "-c", script], {
      EVENT: event,
      QUEUE: queue,
      FULL_TESTS: String(fullTests),
      BASE: await run(["git", "rev-parse", "HEAD^"]),
      TARGET: "HEAD",
      GITHUB_OUTPUT: output,
    });
    return Object.fromEntries(
      readFileSync(output, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
};

/** The outputs that start tests of one application, and those that start checks, builds and packages. */
const testFlags = ["grids", "mail", "runner"];
const flags = ["cloud", "stdlib", "ui", "docs", "images", "packed", "release", "webkit"];
const on = (outputs: Record<string, string>, names: string[]) => names.filter((name) => outputs[name] === "true");

test("the changes job starts the tests of an application only for the application, and every build as before", async () => {
  const [ui, cloud, mail, stdlib, umlaut] = await Promise.all([
    changesOutputs(["packages/ui/src/x.ts"]),
    changesOutputs(["packages/cloud/src/styles/global.css"]),
    changesOutputs(["apps/cloud/services/mail/src/x.ts"]),
    changesOutputs(["packages/stdlib/src/x.ts"]),
    changesOutputs(["packages/stdlib/src/größte Höhe.ts"]),
  ]);
  expect(ui.workspaces).toBe("packages/ui");
  expect(on(ui, testFlags)).toEqual([]);
  expect(on(ui, flags)).toEqual(["ui", "packed", "webkit"]);
  expect(cloud.workspaces).toBe("packages/cloud");
  expect(on(cloud, testFlags)).toEqual([]);
  expect(on(cloud, flags)).toEqual(["cloud", "packed", "webkit"]);
  // A shared package builds the bundle of every application, as before.
  for (const { bundles } of [ui, cloud, stdlib]) expect(bundles?.split(" ").length).toBeGreaterThan(15);
  expect(mail.workspaces).toBe("apps/cloud/services/mail");
  expect(on(mail, testFlags)).toEqual(["mail"]);
  expect(on(mail, flags)).toEqual(["webkit"]);
  expect(mail.bundles).toBe("mail");
  expect(on(stdlib, flags)).toEqual(["cloud", "stdlib", "ui", "packed", ...(stdlib.webkit === "true" ? ["webkit"] : [])]);
  expect(umlaut).toEqual(stdlib);
}, 60_000);

test("a critical path runs every test, the label and a name that Git quotes run everything, and the queue leaves out nothing", async () => {
  const [criticalPath, labeled, quoted, queued, queuedMail] = await Promise.all([
    changesOutputs(["apps/cloud/services/mail/src/schema.sql"]),
    changesOutputs(["apps/cloud/services/weather/src/x.ts"], { fullTests: true }),
    changesOutputs(['apps/cloud/services/weather/src/a "b".ts']),
    changesOutputs(["packages/cloud/src/styles/global.css"], { event: "merge_group" }),
    changesOutputs(["apps/cloud/services/mail/src/x.ts"], { event: "merge_group" }),
  ]);
  for (const outputs of [criticalPath, labeled, quoted, queued, queuedMail]) {
    expect(outputs.workspaces).toBe("all");
    expect(JSON.parse(outputs.webkitshards!)).toHaveLength(fullCounts.webkit);
    expect(outputs.integrationtests).toBe("true");
    expect(outputs.webkit).toBe("true");
  }
  for (const outputs of [criticalPath, labeled, quoted, queued]) expect(on(outputs, testFlags)).toEqual(testFlags);
  // As before, the queue certifies Grids only for Grids and shared code.
  expect(on(queuedMail, testFlags)).toEqual(["mail"]);
  // The label and a quoted name also start every build and check.
  const everything = flags.filter((flag) => flag !== "release");
  for (const outputs of [labeled, quoted]) expect(on(outputs, everything)).toEqual(everything);
}, 60_000);

test("the queue of a line runs what its entry changes, as the pull request does, and everything when it cannot tell", async () => {
  const line = { event: "merge_group", queue: "refs/heads/line/next" };
  const main = { event: "merge_group", queue: "refs/heads/main" };
  const notebooks = ["apps/cloud/services/notebooks/src/x.ts"];
  const [pull, queued, ofMain, editor, cloud, criticalPath, unreadable] = await Promise.all([
    changesOutputs(notebooks),
    changesOutputs(notebooks, line),
    changesOutputs(notebooks, main),
    changesOutputs(["packages/ui/src/text-editor/table.ts"]),
    changesOutputs(["packages/cloud/src/styles/global.css"], line),
    changesOutputs(["apps/cloud/services/mail/src/schema.sql"], line),
    changesOutputs(notebooks, { ...line, mainFactory: null }),
  ]);
  expect(queued).toEqual(pull);
  expect(queued.workspaces).toBe("apps/cloud/services/notebooks");
  // Both browsers: Chromium in the unit tests, WebKit in its own job.
  expect(queued.webkit).toBe("true");
  // Grids, Mail and Runner are tested with their own changes, not with every shared path as in the queue of main.
  expect(on(cloud, testFlags)).toEqual([]);
  for (const outputs of [ofMain, criticalPath, unreadable]) {
    expect(outputs.workspaces).toBe("all");
    expect(JSON.parse(outputs.webkitshards!)).toHaveLength(fullCounts.webkit);
  }
  // The text editor alone still builds the package, its packed consumers and every application, which hold the size limits.
  expect(editor.workspaces).toBe(textEditor.dir);
  expect(on(editor, flags)).toEqual(["ui", "packed", "webkit"]);
  expect(editor.bundles?.split(" ").length).toBeGreaterThan(15);
}, 60_000);

test("the changes job adds the critical paths of main, and runs every test when it cannot read them", async () => {
  const file = "apps/cloud/services/weather/src/x.ts";
  const [same, more, none, broken] = await Promise.all([
    changesOutputs([file]),
    changesOutputs([file], { mainFactory: JSON.stringify({ critical: [file] }) }),
    changesOutputs([file], { mainFactory: null }),
    changesOutputs([file], { mainFactory: "{" }),
  ]);
  expect(same.workspaces).toBe("apps/cloud/services/weather");
  for (const outputs of [more, none, broken]) {
    expect(outputs.workspaces).toBe("all");
    expect(on(outputs, testFlags)).toEqual(testFlags);
  }
  // Only a checkout of the whole history brings the other branches along, and with them origin/main.
  expect(ci.split("fetch-depth: ${{ github.event_name == 'pull_request' && '0' || '2' }}")).toHaveLength(3);
}, 60_000);

test("the changes job compares the planned times of the two commits whose files it lists", async () => {
  const path = "scripts/test-weights.json";
  const before = JSON.stringify(planned);
  const after = JSON.stringify(withBrowser({ "@k2b/cloud-app-weather src/b.browser.test.ts": 9 }));
  const other = "apps/cloud/services/mail/src/größte Höhe.ts";
  const [retimed, alone, added, queued] = await Promise.all([
    changesOutputs([other, { path, before, after }]),
    changesOutputs([{ path, before, after }]),
    changesOutputs([other, { path, after }]),
    changesOutputs([other, { path, before, after }], { event: "merge_group" }),
  ]);
  expect(retimed.workspaces).toBe("apps/cloud/services/mail apps/cloud/services/weather");
  expect(on(retimed, testFlags)).toEqual(["mail"]);
  for (const outputs of [alone, added, queued]) expect(outputs.workspaces).toBe("all");
}, 60_000);

test("the command lists and compares one pair of commits, and runs the full set when the base is missing or wrong", async () => {
  const repo = mkdtempSync(join(tmpdir(), "cloud-affected-compare-"));
  try {
    const run = async (...args: string[]) => {
      const child = Bun.spawn(args, { cwd: repo, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      return { code, stdout: stdout.trim(), stderr };
    };
    const git = async (...args: string[]) => {
      const { code, stdout, stderr } = await run(
        "git",
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.test",
        "-c",
        "commit.gpgsign=false",
        ...args,
      );
      if (code !== 0) throw new Error(`git ${args.join(" ")} failed (exit ${code}): ${stderr}`);
      return stdout;
    };
    const path = "scripts/test-weights.json";
    const times = (lines: Record<string, number>) => JSON.stringify(withBrowser(lines), null, 2);
    const commit = async (files: Record<string, string>) => {
      for (const [file, content] of Object.entries(files)) {
        await mkdir(dirname(join(repo, file)), { recursive: true });
        writeFileSync(join(repo, file), content);
      }
      await git("add", ".");
      await git("commit", "-qm", "change");
      return git("rev-parse", "HEAD");
    };
    await git("init", "-q", "--initial-branch=main", "--template=");
    const moved = "export const moved = true;\n".repeat(20);
    const base = await commit({ "factory.json": factory, [path]: times({}), "packages/luma/src/old.ts": moved });
    // main went on and changed only this file: one line that the pull request has too.
    const main = await commit({ [path]: times({ "@k2b/cloud x": 1 }) });
    await git("update-ref", "refs/remotes/origin/main", main);
    await git("checkout", "-qb", "feature", base);
    const first = await commit({ "packages/ui/src/v2/a b.tsx": "1", [path]: times({ "@k2b/cloud x": 1 }) });
    const head = await commit({ "packages/ui/src/v2/a b.tsx": "2", [path]: times({ "@k2b/cloud x": 1, "@k2b/ui x": 1 }) });
    await mkdir(join(repo, "packages/stdlib/src"), { recursive: true });
    await git("mv", "packages/luma/src/old.ts", "packages/stdlib/src/new.ts");
    const renamed = await commit({});

    const command = ["bun", join(workspaceRoot, "scripts/affected-workspaces.ts"), "--event", "pull_request", "--queue", ""];
    const selected = async (from: string, to: string) => {
      const { code, stdout, stderr } = await run(...command, "--compare", from, to);
      return { code, workspaces: /^workspaces=(.*)$/m.exec(stdout)?.[1], warned: stderr.includes("::warning") };
    };
    const everything = { code: 0, workspaces: "all", warned: true };
    // The tip of main changes the same files against the head as the merge base does, but hides the line that both added.
    expect(await git("diff", "--name-only", main, head)).toBe(await git("diff", "--name-only", base, head));
    const [right, tip, step, move, same, ...missing] = await Promise.all([
      selected(base, head),
      selected(main, head),
      selected(first, head),
      selected(head, renamed),
      selected(head, head),
      selected("", head),
      selected(base, ""),
      selected("0".repeat(40), head),
      selected(head, base),
    ]);
    expect(right).toEqual({ code: 0, workspaces: "packages/cloud packages/ui", warned: false });
    expect(tip).toEqual(everything);
    // From a later commit of the pull request, the list and the lines both begin there.
    expect(step).toEqual({ code: 0, workspaces: "packages/ui", warned: false });
    expect(move).toEqual({ code: 0, workspaces: "packages/luma packages/stdlib", warned: false });
    expect(same).toEqual({ ...everything, warned: false });
    expect(missing).toEqual([everything, everything, everything, everything]);
    // Without the two commits there is no answer, and the changes job then runs everything.
    expect((await run(...command)).code).toBe(2);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}, 60_000);

test("the label and a pull request from a line to main run everything, and setting the label starts no run", () => {
  // So does a pull request from a line to main, whose queue ran only a part of the tests.
  expect(changesStep).toContain(
    "FULL_TESTS: ${{ contains(github.event.pull_request.labels.*.name, 'full-tests') || (github.base_ref == 'main' && startsWith(github.head_ref, 'line/')) }}",
  );
  // A run for a label would cancel the one that is running, and its skipped gate would count as passed.
  expect(ci).toContain("    types: [opened, synchronize, reopened, ready_for_review]\n");
});

test("WebKit follows actual selected browser tests; only selections without one skip it", () => {
  const docs = docsSelection;
  expect(docs.workspaces).toBe("apps/cloud/docs");
  expect(docs.browsertests).toBeTrue();
  expect(emptySelection.workspaces).toBe("");
  expect(emptySelection.browsertests).toBeFalse();
  expect(emptySelection.integrationtests).toBeFalse();
  expect(emptySelection.webkitshards).toEqual([1]);
  expect(emptySelection.integrationshards).toEqual([1]);
  const app = weatherSelection;
  expect(app.workspaces).toBe("apps/cloud/services/weather");
  expect(app.browsertests).toBeTrue();
  expect(app.webkitshards.length).toBeLessThan(fullShards.webkit);
  expect(changesStep).toContain("grep -qx 'browsertests=true'");
});

test("the full set keeps today's shard counts; discovered suites plan the fewest shards that fit the target", () => {
  const weights = {
    unit: { "@x/a": 600, "@x/a behavior": 500, "@x/b": 900, "@x/e": 60, "workspace root scripts": 100 },
    browser: {},
    integration: {},
  };
  const suites = (names: string[]) => names.map((name) => ({ name, cwd: "", command: [] }));
  expect(fullSelection().unitshards).toHaveLength(fullShards.unit);
  // The root suites run in every selection.
  expect(shardsFor("unit", suites(["@x/e", "workspace root scripts"]), weights)).toEqual([1]);
  // 900, 600 + 500 and 100 s: two shards would put 1,100 s on one, above the 15-min target; three fit.
  expect(shardsFor("unit", suites(["@x/a", "@x/a behavior", "@x/b", "workspace root scripts"]), weights)).toEqual([1, 2, 3]);
  expect(shardsFor("unit", suites(["@x/b", "workspace root scripts"]), weights)).toEqual([1, 2]);
  // A brand new browser file has no weight yet, but must contribute the table median.
  expect(shardsFor("webkit", suites(["new-one", "new-two"]), { ...weights, browser: { old: 600 } })).toEqual([1, 2]);
  expect(shardsFor("webkit", [], weights)).toEqual([1]);
});

// #5464: a new integration suite without a weight counts at the runner's estimate (the 90th percentile), not the
// median, so a selection's plan never puts more on a shard than the runner does.
test("a selection with an unweighted integration suite plans it at the runner's estimate and gets enough shards", () => {
  // median 10 s, 90th percentile 500 s
  const integration = Object.fromEntries([
    ["@x/a one", 500],
    ["@x/z big", 500],
    ...Array.from({ length: 8 }, (_, index) => [`@x/z s${index}`, 10]),
  ]);
  const weights = { unit: {}, browser: {}, integration };
  const suites = (names: string[]) => names.map((name) => ({ name, cwd: "", command: [] }));
  // the measured suite alone: 500 s, one shard
  expect(shardsFor("integration", suites(["@x/a one"]), weights)).toEqual([1]);
  // with the new suite at 500 s the selection needs 1,000 s, above the 15-min target: two shards
  expect(shardsFor("integration", suites(["@x/a one", "@x/a new"]), weights)).toEqual([1, 2]);
});

test("new browser files and heavier unit suites grow the measured matrix without raising the target", () => {
  const suites = (count: number): TestSuite[] =>
    Array.from({ length: count }, (_, index) => ({ name: `suite ${index}`, cwd: "", command: [] }));
  const weights = { unit: { measured: 382 }, browser: { measured: 280 }, integration: {} };
  const browser = suites(60);
  expect(measuredShardCount("webkit", browser, weights, 30)).toBe(30);
  browser.push(...suites(1).map((suite) => ({ ...suite, name: "new browser file" })));
  const grown = measuredShardCount("webkit", browser, weights, 30);
  expect(grown).toBe(31);
  expect(Math.max(...planShards(browser, grown, weights.browser).map((shard) => shard.seconds))).toBeLessThanOrEqual(660);
  const unit = suites(30);
  expect(measuredShardCount("unit", unit, weights, 15)).toBe(15);
  expect(measuredShardCount("unit", unit, { ...weights, unit: { measured: 383 } }, 15)).toBe(16);
  expect(measuredShardCount("webkit", suites(1), weights, 30)).toBe(30);
  expect(() => measuredShardCount("webkit", suites(1), { ...weights, browser: { measured: 661 } })).toThrow("one suite exceeds");
});

test("more measured time adds an integration shard to the full set, and every suite still runs in exactly one", async () => {
  const root = mkdtempSync(join(tmpdir(), "cloud-affected-integration-"));
  try {
    // joined, or the runner would take this file for an integration test
    const gated = `import "${["..", "scripts", "fixtures", "test-infra"].join("/")}";`;
    const files = Array.from({ length: 21 }, (_, index) => `s${index}.integration.test.ts`);
    const sources: Record<string, string> = {
      "package.json": JSON.stringify({ workspaces: { packages: ["apps/cloud/services/*"] } }),
      "scripts/README.md": "",
      "tests/README.md": "",
      "apps/cloud/services/a/package.json": JSON.stringify({ name: "@x/a" }),
      "apps/cloud/services/grids/package.json": JSON.stringify({ name: "@x/grids" }),
      "apps/cloud/services/grids/g.integration.test.ts": gated,
      ...Object.fromEntries(files.map((file) => [`apps/cloud/services/a/${file}`, gated])),
    };
    for (const [path, content] of Object.entries(sources)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    const timed = (seconds: number) => ({
      unit: {},
      browser: {},
      // Grids has its own job: its time must not add a shard here.
      integration: { "@x/grids g.integration.test.ts": 800, ...Object.fromEntries(files.map((file) => [`@x/a ${file}`, seconds])) },
    });
    // 21 suites fill seven shards of 15 minutes with 15% in reserve up to 255 s each.
    for (const [seconds, count] of [
      [10, 7],
      [255, 7],
      [256, 8],
    ] as const) {
      const weights = timed(seconds);
      const counts = await testShardCounts("all", root, weights);
      expect({ seconds, count: counts.integration }).toEqual({ seconds, count });
      expect(fullSelection(counts).integrationshards).toEqual(Array.from({ length: count }, (_, index) => index + 1));
      // What each job of the matrix runs, with the arguments of ci.yml.
      const ran: string[] = [];
      for (const shard of fullSelection(counts).integrationshards) {
        const options = parseArgs(["--integration", "--exclude", "grids", "--shard", `${shard}/${count}`, "--workspaces", "all"]);
        const suites = await discoverTestSuites(root, { ...options, shard: undefined });
        ran.push(...selectSuites(suites, options, root, weights).map((suite) => suite.name));
      }
      expect(ran.toSorted()).toEqual(files.map((file) => `@x/a ${file}`).toSorted());
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the plan of every single workspace fits the target", () => {
  for (const dir of dirs) {
    const selected = select(`${dir}/x`);
    // Every file of these applications is critical.
    if (selected === "all") {
      expect(["apps/cloud/services/oauth", "apps/cloud/services/proxy-auth"]).toContain(dir);
      continue;
    }
    expect(selected).toEqual([dir]);
    for (const kind of ["unit", "webkit", "integration"] as const) {
      const shards = shardsFor(kind, selectedSuites(kind, selected));
      expect(shards.length).toBeGreaterThan(0);
      expect(shards.length).toBeLessThanOrEqual(fullCounts[kind]);
    }
  }
});

test("the runner keeps only the selected workspaces and the root suites; `all` keeps every suite, an empty list only the root", () => {
  const suite = (dir: string): TestSuite => ({ name: dir, cwd: join(workspaceRoot, dir), command: [] });
  const suites = ["apps/cloud/services/mail", "apps/cloud/services/mailbox", "apps/cloud/services/chat", "tests", "scripts"].map(suite);
  const names = (args: string[]) => selectSuites(suites, parseArgs(args), workspaceRoot).map((item) => item.name);
  expect(names(["--workspaces", "apps/cloud/services/mail"])).toEqual(["apps/cloud/services/mail", "tests", "scripts"]);
  expect(names(["--workspaces", "apps/cloud/services/mail apps/cloud/services/chat"])).toEqual([
    "apps/cloud/services/mail",
    "apps/cloud/services/chat",
    "tests",
    "scripts",
  ]);
  expect(names(["--workspaces", "all"])).toEqual(suites.map((item) => item.name));
  // A change only to rule files selects no workspace: the root suites still run.
  expect(names(["--workspaces", ""])).toEqual(["tests", "scripts"]);
  expect(() => parseArgs(["--workspaces"])).toThrow();
});

test("a planned selection fits its shards the same way the runner splits it", () => {
  const selected = select("apps/cloud/services/mail/src/x.ts");
  if (selected === "all") throw new Error("this file of Mail is not critical");
  const { unit } = committedWeights;
  const owned = selectedSuites("unit", selected);
  const count = shardsFor("unit", owned).length;
  expect(Math.max(...planShards(owned, count, unit).map((shard) => shard.seconds))).toBeLessThanOrEqual(shardTargetMinutes() * 60);
});

test("a selection error runs the full set, also without a repository to read", async () => {
  expect(
    await selectTests("pull_request", ["apps/cloud/services/weather/src/x.ts"], factory, join(workspaceRoot, "missing-selection-root")),
  ).toEqual(fullSelection());
  for (const event of ["merge_group", "schedule", "workflow_dispatch"])
    expect(
      await selectTests(event, ["apps/cloud/services/weather/src/x.ts"], factory, join(workspaceRoot, "missing-selection-root")),
    ).toEqual(fullSelection());
  expect(changesStep).toContain("|| selection=$(bun scripts/affected-workspaces.ts --all)");
});
