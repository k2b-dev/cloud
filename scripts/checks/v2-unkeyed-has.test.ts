import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rule } from "./v2-unkeyed-has";

const run = async (css: string, baseline?: string, fix = false) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-v2-unkeyed-has-"));
  try {
    await mkdir(join(root, "packages/ui/src/v2"), { recursive: true });
    await mkdir(join(root, "scripts/checks"), { recursive: true });
    await writeFile(join(root, "packages/ui/src/v2/v2.css"), css);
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

test("the baseline holds known arguments with their reasons, and --fix removes the ones that are gone", async () => {
  const css = ".a:has(:focus-visible) { color: red; }";
  const known = ":focus-visible:where(:not(solid-island):not(solid-client)) # a reason\n";
  expect((await run(css, known)).found).toEqual([]);
  // a second one needs its own line
  expect((await run(`${css}\n.b:has(:focus-visible) { color: red; }`, known)).found).toEqual(["packages/ui/src/v2/v2.css:2"]);
  // a line whose argument is gone fails, and --fix writes the baseline without it, keeping the others' reasons
  const stale = `${known}> *:where(:not(solid-island):not(solid-client))\n`;
  expect((await run(css, stale)).found).toEqual(["scripts/checks/v2-unkeyed-has.baseline:"]);
  const fixed = await run(css, stale, true);
  expect(fixed.found).toEqual([]);
  expect(fixed.written.split("\n").filter((line) => line && !line.startsWith("#"))).toEqual([
    ":focus-visible:where(:not(solid-island):not(solid-client)) # a reason",
  ]);
});
