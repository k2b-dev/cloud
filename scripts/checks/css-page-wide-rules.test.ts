import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Known, pageWideRules, pageWideRulesOf } from "./css-page-wide-rules";

/** What the rule reads: each selector of a stylesheet, nested ones resolved. */
const refused = (css: string) => pageWideRulesOf(css.includes("{") ? css : `${css} { margin: 0; }`).length > 0;

const expectRefused = (expected: boolean, sheets: string[]) => {
  for (const css of sheets) expect([css, refused(css)]).toEqual([css, expected]);
};

// The shapes are the three that the head of the rule names. The first two rules of the last list passed an earlier
// version of the check, which took a class above a tag for a small part of a page.
test("refuses a rule with no name before + or ~ and none on the styled part", () => {
  expectRefused(true, [
    ".week > * + *",
    ".k2b-ui :where(.list) > :not([hidden]) ~ :not([hidden])",
    ".prose :where(h2 + *):not(:where(.plain, .plain *))",
    ".box > * + .c *",
    ".box > h2 + .c *",
    ".box > h2 + .lead a",
    "input + .switch span",
    ".box > h2 + .c span",
    ".list > * + .row span",
    ".list > * + .row > div",
    "input + .c label",
    ".box > :first-child ~ .c div",
    ".box > h2 + .c > :is(a, span)",
    ".prose > h2 + :where(.prose > li)",
    ".a:has(> h2 + p)",
    ".x:is(h2 + .c) span",
    ".box > :not([hidden]) ~ .c :not([hidden])",
    ".a { & > * { & + * { margin: 0; } } }",
    ".a, .b { & > * + * { margin: 0; } }",
  ]);
});

test("refuses + and ~ with no class, id or attribute on the part after it or on its parent", () => {
  expectRefused(true, [
    ".fields + *",
    ".fields ~ *",
    ".fields + :not(.foot)",
    ".fields ~ :not([data-b])",
    ".fields + :not(:first-child)",
    ".fields + div",
    ".fields + *::before",
    ".fields + :is(:not(.foot), .b)",
    ".fields + :is(.b, li)",
    ".box .fields + button",
    ".box > .fields + * > .inner",
    ".shell > .main ~ *",
    ".fields + :where(.box *)",
    ".fields + :where(div > *)",
    ".fields + :where(.box > *, .g *)",
    ".fields + :where(.box > * > *)",
    '.fields + [data-a="+ *"] + li',
    ".w-1\\/2 + li",
    "td + td",
    "span + span",
    ".a\\+b + li",
    ".k2b-mobile-shell__body .a + li",
    ".k2b-chat-timeline__content .field + article",
    ".k2-drawer .field + li",
  ]);
});

test("refuses an attribute selector on class before a part without a name", () => {
  expectRefused(true, [
    '.text [class~="marked"] span:not([class~="marked"])',
    '.prose :where(p):not(:where([class~="plain"], [class~="plain"] *))',
    '[class^="a"] *',
    "[class] *",
  ]);
});

test("refuses the same inside pseudo-classes, nested rules and at-rules", () => {
  expectRefused(true, [
    ":is(.fields + *)",
    ":where(.box .fields + li)",
    ".prose :where(h2 + p)",
    ":not(.b ~ *)",
    ".box > :not(.b ~ *)",
    ".x:has(.fields + *)",
    ".x:not(:has(.fields ~ li))",
    ".x:has(:nth-child(1 of .fields + *))",
    ":has(> .fields + *)",
    ".x:has(> .a > .b + *)",
    ".x:has(~ .c .fields + li)",
    ".list > :has(~ *)",
    ":nth-child(1 of .fields + *)",
    ".x:nth-last-child(2n + 1 of * + *)",
    ".x:not(:nth-child(1 of :is(* + *)))",
    ".section:not([data-floating], :not(.notice, .guidance) ~ *) > .body",
    ".box div:nth-child(1 of .fields + li)",
    ".a { > .b + li { margin: 0; } }",
    ".a { & + * { margin: 0; } }",
    ".a { + * { margin: 0; } }",
    "@media (min-width: 40rem) { .a + li { margin: 0; } }",
    "@layer components { @media print { .list { > * + * { margin: 0; } } } }",
    "@utility divided { > * + * { margin: 0; } }",
  ]);
});

test("accepts the forms that the conventions recommend", () => {
  expectRefused(false, [
    ".list { display: flex; gap: 0.5rem; }",
    ".list > :not(:first-child)",
    ":where(.list > :not([hidden])):not(:nth-child(1 of :not([hidden])))",
    ".section:where(:nth-child(1 of :not(.notice)):nth-last-child(1 of :not(.notice)))",
    ".a + .b",
    ".a ~ .b",
    ".list > .a + :where(.list > *)",
    ".shell > .side ~ .main ~ :where(.shell > *):not(.side)",
    ".a *",
  ]);
});

test("accepts a name on the part after + or ~ and rules that have neither", () => {
  expectRefused(false, [
    ".tick > input + .ti",
    ".tick > input + :where(.ti)",
    ".fields + [data-b]",
    ".fields + #foot",
    ".fields + li.row",
    ".fields + :is(.box > *, .g)",
    ".fields + :where(.box > li)",
    ".box > * + .c .d",
    ".box > h2 + .lead .link",
    "input + .switch [data-on]",
    "h2 + .a",
    ".a:has(> h2 + .b)",
    ".x:not(h2 + li)",
    ".a + .b span",
    ".box > .zz + .c a",
    ".list > .x + .row > div",
    "input.toggle ~ .c div",
    ".a:has(> .z + p)",
    ".x:nth-child(1 of .fields + .foot)",
    ".x:not(.b + *)",
    ".x:has(~ .b)",
    ".a:has(~ *)",
    ".a:has(~ :not(.b))",
    ".shell:has(> .main + *) > .body",
    ".x:has(> .fields + li .y)",
    ".x:nth-child(2n + 1)",
    ".a > *",
    ".prose :where(p):not(:where(.plain, .plain *))",
    '.v2 :where([class^="k2-"]) > .a',
    '.text span:not([class~="marked"])',
    ".a > .b { & + & { margin: 0; } }",
    "@utility row { & + & { margin: 0; } }",
  ]);
});

const inWorkspace = async (files: Record<string, string>, known: Known[]) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-css-page-wide-"));
  try {
    for (const [file, css] of Object.entries(files)) {
      await mkdir(join(root, file, ".."), { recursive: true });
      await Bun.write(join(root, file), css);
    }
    return await pageWideRules(known).run({ workspaceRoot: root, fix: false, flags: new Set() });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("reads the stylesheets of every page and what they import, and names the rule, its place and a cheaper way", async () => {
  const findings = await inWorkspace(
    {
      "packages/ui/src/styles/lists.css": "/* .a > * + * */\n.list {\n  color: red;\n}\n.list > * + * {\n  margin: 0;\n}\n",
      "packages/cloud/src/styles/global.css": '@import "../widget/map.css";\n',
      "packages/cloud/src/widget/map.css": ".a + li { margin: 0; }\n",
      "apps/cloud/services/demo/src/styles/app.css": ".list > * + * { margin: 0; }\n",
    },
    [],
  );
  expect(findings.map(({ file, line }) => ({ file, line }))).toEqual([
    { file: "packages/cloud/src/widget/map.css", line: 1 },
    { file: "packages/ui/src/styles/lists.css", line: 5 },
  ]);
  expect(findings[1]?.message).toContain(".list > * + *");
  expect(findings[1]?.message).toContain(":not(:first-child)");
});

test("passes a known rule once and reports a known rule that is gone", async () => {
  const known = [{ reason: "cells", rules: ["packages/ui/src/styles/t.css:td + td", "packages/ui/src/styles/t.css:th + th"] }];
  const findings = await inWorkspace(
    { "packages/ui/src/styles/t.css": "td + td { margin: 0; }\n@media print { td + td { margin: 0; } }\n" },
    known,
  );
  expect(findings.map(({ line }) => line)).toEqual([2, undefined]);
  expect(findings[1]?.message).toContain("th + th");
});
