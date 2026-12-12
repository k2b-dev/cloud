import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unkeyedHas } from "../../packages/ui/scripts/v2-unkeyed-has";
import { rule } from "./v2-unkeyed-has";

const run = async (css: string, baseline?: string, fix = false, chart?: string) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-v2-unkeyed-has-"));
  try {
    await mkdir(join(root, "packages/ui/src/v2"), { recursive: true });
    await mkdir(join(root, "packages/ui/src/styles"), { recursive: true });
    await mkdir(join(root, "scripts/checks"), { recursive: true });
    await writeFile(join(root, "packages/ui/src/v2/v2.css"), css);
    if (chart !== undefined) await writeFile(join(root, "packages/ui/src/styles/chart.css"), chart);
    if (baseline !== undefined) await writeFile(join(root, "scripts/checks/v2-unkeyed-has.baseline"), baseline);
    const found = await rule.run({ workspaceRoot: root, fix, flags: new Set() });
    const written = baseline === undefined ? "" : await readFile(join(root, "scripts/checks/v2-unkeyed-has.baseline"), "utf8");
    return { found: found.map((finding) => `${finding.file?.slice(root.length + 1)}:${finding.line ?? ""}`), written };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("a :has() argument whose subject names a class, id, attribute or tag passes, also split out of an :is()", async () => {
  const css = [
    ".a:has(> .b) { color: red; }",
    ".a:has(> #b, > [data-b], > td) { color: red; }",
    ".a:has(> .x > .b, > .x > .c) { color: red; }",
    ".a:has(> .b:not(.c)) { color: red; }",
  ].join("\n");
  expect((await run(css)).found).toEqual([]);
});

test("a :has() argument whose subject names none of them fails at its source line, also as the island wrapper's copy", async () => {
  const css = [
    ".a { color: red; }",
    ".a:has(> *) { color: red; }",
    ".a:has(> :is(.b, .c)) { color: red; }",
    ".a:not(:has(:focus-visible)) { color: red; }",
  ].join("\n");
  // `> *` and `> :is(…)` also hold through a wrapper (`> :where(solid-island, solid-client) > …`), so each counts twice
  expect((await run(css)).found).toEqual([
    "packages/ui/src/v2/v2.css:2",
    "packages/ui/src/v2/v2.css:2",
    "packages/ui/src/v2/v2.css:3",
    "packages/ui/src/v2/v2.css:3",
    "packages/ui/src/v2/v2.css:4",
  ]);
});

test("a :has() argument that looks at a following sibling and asks a place fails once, as written (#5652)", async () => {
  const css = [
    ".a:has(+ .seam:not(:last-child)) > .b { color: red; }",
    ".a:has(~ .x > .y:nth-child(1 of .z)) { color: red; }",
    // the anchor asks its own place; a sibling without a place; a place without a sibling
    ".a:not(:nth-last-child(1 of .a)) > .b { color: red; }",
    ".a:has(+ .seam) { color: red; }",
    ".a:has(> .b:last-child) { color: red; }",
  ].join("\n");
  expect((await run(css)).found).toEqual(["packages/ui/src/v2/v2.css:1", "packages/ui/src/v2/v2.css:2"]);
  expect((await run(css, '"+ .seam:not(:last-child)" # a reason\n"~ .x > .y:nth-child(1 of .z)"\n')).found).toEqual([]);
});

test("the baseline holds known arguments with their reasons, and --fix removes the ones that are gone", async () => {
  const css = ".a:has(:focus-visible) { color: red; }";
  const known = '":focus-visible:where(:not(solid-island):not(solid-client))" # a reason\n';
  expect((await run(css, known)).found).toEqual([]);
  // a second one needs its own line
  expect((await run(`${css}\n.b:has(:focus-visible) { color: red; }`, known)).found).toEqual(["packages/ui/src/v2/v2.css:2"]);
  // a line whose argument is gone fails, and --fix writes the baseline without it, keeping the others' reasons
  const stale = `${known}"> *:where(:not(solid-island):not(solid-client))"\n`;
  expect((await run(css, stale)).found).toEqual(["scripts/checks/v2-unkeyed-has.baseline:"]);
  const fixed = await run(css, stale, true);
  expect(fixed.found).toEqual([]);
  expect(fixed.written.split("\n").filter((line) => line && !line.startsWith("#"))).toEqual([
    '":focus-visible:where(:not(solid-island):not(solid-client))" # a reason',
  ]);
  // a line that is no JSON string is a finding, not a crash
  expect((await run(css, ":focus-visible # a reason\n")).found).toEqual(["scripts/checks/v2-unkeyed-has.baseline:"]);
});

test("a # or a quote inside an argument stays part of its baseline line", async () => {
  const chart = '.k2b-chart:has(> :not([title="a # b"])) { color: red; }';
  const known = `${JSON.stringify('> :not([title="a # b"])')} # a reason\n`;
  expect(known).toBe('"> :not([title=\\"a # b\\"])" # a reason\n');
  const fixed = await run(".a { color: red; }", known, true, chart);
  expect(fixed.found).toEqual([]);
  expect(fixed.written.endsWith(known)).toBe(true);
});

test("an @scope prelude with only a limit counts too", async () => {
  const css = "@scope to (.stop:has(> *)) {\n  .x { color: red; }\n}";
  expect((await run(css)).found).toEqual(["packages/ui/src/v2/v2.css:1", "packages/ui/src/v2/v2.css:1"]);
});

test("a pseudo-class with an escape in its name fails, in the chart's sheet and in v2.css", async () => {
  const chart = ".k2b-chart { color: red; }\n.k2b-chart:\\68 as(> *) { color: red; }";
  expect((await run(".a { color: red; }", undefined, false, chart)).found).toEqual(["packages/ui/src/styles/chart.css:2"]);
  // the island transform refuses it in v2.css; the rule reports that instead of stopping
  expect((await run(".a > .b:\\68 as(> *) { color: red; }")).found).toEqual(["packages/ui/src/v2/v2.css:"]);
});

test("an escape outside a string in an at-rule's keyword or an @scope prelude fails; one inside a string does not", async () => {
  const css = [
    "@sco\\pe (.a:has(> *)) { .x { color: red; } }",
    "@sco\\70 e to (.a:\\68 as(> *)) { .x { color: red; } }",
    '@scope ([title="a\\")"]) { .x { color: red; } }',
  ].join("\n");
  expect((await run(css)).found).toEqual(["packages/ui/src/v2/v2.css:1", "packages/ui/src/v2/v2.css:2"]);
  expect((await run(".a { color: red; }", undefined, false, css)).found).toEqual([
    "packages/ui/src/styles/chart.css:1",
    "packages/ui/src/styles/chart.css:2",
  ]);
});

test("a quote inside a comment opens no string that could hide an escape", async () => {
  const css = '.a/*"*/:\\68 as(> *)/*"*/ { color:red }';
  expect((await run(".a { color: red; }", undefined, false, css)).found).toEqual(["packages/ui/src/styles/chart.css:1"]);
  expect((await run(css)).found.map((at) => at.replace(/:\d*$/, ""))).toEqual(["packages/ui/src/v2/v2.css"]);
});

test("a parenthesis inside a string or a comment and an upper-case TO leave an @scope prelude readable", async () => {
  expect((await run('@scope ([title=")"]) TO (.b:has(> .c)) {\n  .x { color: red; }\n}')).found).toEqual([]);
  expect((await run("@scope (.a/*(*/) {\n  .x { color: red; }\n}")).found).toEqual([]);
});

test("--fix writes nothing when a sheet cannot be read in full", async () => {
  const known = '":focus-visible:where(:not(solid-island):not(solid-client))" # a reason\n';
  const css = ".a:has(:focus-visible) { color: red; }\n.b:\\68 as(> *) { color: red; }";
  const fixed = await run(css, known, true);
  expect(fixed.found).toEqual(["packages/ui/src/v2/v2.css:", "scripts/checks/v2-unkeyed-has.baseline:"]);
  expect(fixed.written).toBe(known);
  const chart = await run(".a:has(:focus-visible) { color: red; }", known, true, ".k2b-chart:\\68 as(> *) { color: red; }");
  expect(chart.found).toEqual(["packages/ui/src/styles/chart.css:1", "scripts/checks/v2-unkeyed-has.baseline:"]);
  expect(chart.written).toBe(known);
});

test("the roots and limits of an @scope prelude count like a rule's selector", async () => {
  const css = [".a { color: red; }", "@scope (.b:has(> *)) to (.c:has(:focus-visible)) {", "  .d { color: red; }", "}"].join("\n");
  expect((await run(css)).found).toEqual(["packages/ui/src/v2/v2.css:2", "packages/ui/src/v2/v2.css:2", "packages/ui/src/v2/v2.css:2"]);
});

test("the chart's stylesheet, which the shipped v2.css carries as written, counts at its own lines", async () => {
  const chart = [".k2b-chart { color: red; }", ".k2-ui .k2b-chart:has(> *) { color: red; }"].join("\n");
  expect((await run(".a:has(> .b) { color: red; }", undefined, false, chart)).found).toEqual(["packages/ui/src/styles/chart.css:2"]);
});

test("an argument's key collapses whitespace between its parts but keeps strings as written", () => {
  const keys = unkeyedHas(
    ['.a:has(>\n    :not([title="a  b"])) { color: red; }', '.a:has(> :not([title="a b"])) { color: red; }'].join("\n"),
  ).map((found) => found.key);
  expect(keys).toEqual(['> :not([title="a  b"])', '> :not([title="a b"])']);
});
