import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cssSelectors } from "./css-has-scope";
import { isPageWide, rule } from "./css-page-wide-rules";

/** What the rule reads: each selector of a stylesheet, nested ones resolved. */
const refused = (css: string) =>
  cssSelectors(css.includes("{") ? css : `${css} { margin: 0; }`).some(({ selector }) => isPageWide(selector));

// The shapes were measured one at a time in Chromium, in lists of 60 rows with 2,600 elements: rows with and without a
// `+` rule of their own, alone and beside the stylesheet of every page, and once more inside every element that a shape
// names, because a rule below a missing element costs nothing. A refused shape styles more than 2,500 elements
// for one row that goes or one class that changes, an accepted one fewer than 100.
test("refuses + and ~ with no name before it or on the styled part, at any depth of a selector", () => {
  for (const css of [
    ".week > * + *",
    ".k2b-ui :where(.list) > :not([hidden]) ~ :not([hidden])",
    ".prose :where(h2 + *):not(:where(.plain, .plain *))",
    ".tick > input:checked + *",
    ".section:not([data-floating], :not(.notice, .guidance) ~ *) > .body",
    ".notes li > p:first-child ~ :not(p)",
    ".box > * + .c *",
    ".text h2 + p > *",
    ":is(.a, p) + *",
    ".a > * + *::before",
    ".a { & > * { & + * { margin: 0; } } }",
    ".a { > * + * { margin: 0; } }",
    ".a, .b { & > * + * { margin: 0; } }",
  ]) {
    expect([css, refused(css)]).toEqual([css, true]);
  }
});

test("refuses + and ~ with no name after it, which the browser tries on every element, also below a name", () => {
  for (const css of [
    ".fields + *",
    ".fields ~ *",
    ".fields + :not(.foot)",
    ".fields ~ :not(.foot)",
    ".fields + :not([data-b])",
    ".fields + :not(:first-child)",
    ".fields + div",
    ".k2b-ui .fields + :not(.foot)",
    ".k2b-ui .fields ~ :not([data-b])",
    ".fields + :is(:not(.foot), .b)",
    ".a + :where(.b + *)",
    ":not(.b ~ *)",
    ":where(.box .fields + *)",
    ":is(.box, .other) .fields + *",
    ".box + .fields + *",
    ".k2-ui .fields + *",
    ".a, .b { & + * { margin: 0; } }",
    ".shell > .main ~ *",
    ".box > .fields + :not(.foot)",
    ":where(.box) .fields + *",
    ".box > :not(.b ~ *)",
    ".box .fields + div > *",
    ".fields + :where(.box *)",
    ".fields + :where(.box > *, .g *)",
    ".fields + :where(div > *)",
    ".a { > .b + * { margin: 0; } }",
  ]) {
    expect([css, refused(css)]).toEqual([css, true]);
  }
});

test("refuses a tag after + or ~ below an element that holds the page", () => {
  for (const css of [
    ".k2b-mobile-shell > .main + div",
    ".k2b-app-workspace .fields + div",
    ".k2b-app-workspace[data-flat] .fields ~ div",
    ".own.k2b-app-workspace .fields + div",
    "html[data-x] .fields + div",
    ".k2-ui .k2-pane .fields + div",
    ".k2b-mobile-shell__main .fields + li",
    ".k2b-mobile-shell__body .fields + li",
    ".k2b-app-workspace__level-body .fields + li",
    ".k2b-app-workspace__main-pane .fields + li",
    ".k2-ws-main > .k2-pane > .k2-scroll .fields + li",
    ".k2b-panel-dialog__body .fields ~ li",
    "main .fields + li",
    "[data-cloud-app-area] .fields + li",
  ]) {
    expect([css, refused(css)]).toEqual([css, true]);
  }
});

test("refuses the same inside :nth-child(… of …) and :has(), which ask other elements than the one they stand on", () => {
  for (const css of [
    ":nth-child(1 of .fields + *)",
    ":nth-last-child(1 of .fields + *)",
    ".x:nth-child(1 of * + *)",
    ".x:nth-last-child(2n + 1 of * + *)",
    ".x:nth-child(1 of .fields + *)",
    ".x:nth-last-child(1 of .fields ~ :not(.foot))",
    ".x:not(:nth-child(1 of :is(* + *)))",
    ".box div:nth-child(1 of .fields + *)",
    ".x:has(.fields + *)",
    ".x:not(:has(.fields ~ :not(.foot)))",
    ".x:has(:nth-child(1 of .fields + *))",
    ":has(> .fields + *)",
  ]) {
    expect([css, refused(css)]).toEqual([css, true]);
  }
});

test("refuses an attribute selector on class before a part without a name", () => {
  for (const css of [
    '.text [class~="marked"] span:not([class~="marked"])',
    '.prose :where(p):not(:where([class~="plain"], [class~="plain"] *))',
    '[class^="a"] *',
    "[class] *",
  ]) {
    expect([css, refused(css)]).toEqual([css, true]);
  }
});

test("accepts a name on the part after + or ~ or on its parent, and a child that asks for its own place", () => {
  for (const css of [
    ".week > :where(:not(:first-child))",
    ":where(.k2b-ui .list > :not([hidden])):not(:nth-child(1 of :not([hidden])))",
    ".section:not([data-floating]):where(:nth-child(1 of :not(.notice)):nth-last-child(1 of :not(.notice)))",
    ".tick > input + .ti",
    ".tick > input + :where(.ti)",
    ".shell > .main ~ :where(.shell > *)",
    ".shell > .side ~ .main ~ :where(.shell > *):not(.side)",
    ".fields + :is(.box > *, .g)",
    ":where(.box > .fields + :where(.box > *))",
    ".box .fields + button",
    ".fields + .x:not(.foot)",
    ".fields + * > .inner",
    ".box > * + .c .d",
    ".prose :where(h2 + :is(p, ul))",
    ".a:has(~ :not(.b))",
    ".shell:has(> .main + *) > .body",
    ".x:nth-child(1 of .fields + .foot)",
    ":nth-child(2n + 1)",
    ".a:not(.b + *)",
    ".a > *",
    ".prose :where(p):not(:where(.plain, .plain *))",
    '.v2 :where([class^="k2-"]) > .a',
    '.v2 :where([class^="k2-"])::before',
    '.text span:not([class~="marked"])',
    ".a > .b { & + & { margin: 0; } }",
  ]) {
    expect([css, refused(css)]).toEqual([css, false]);
  }
});

test("reads only the stylesheets of every page and names the rule, its place and a cheaper way", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-css-page-wide-"));
  try {
    for (const [file, css] of [
      ["packages/ui/src/styles/lists.css", "/* .a > * + * */\n.list {\n  color: red;\n}\n.list > * + * {\n  margin: 0;\n}\n"],
      ["packages/cloud/src/styles/named.css", ".list > .item + .item { margin: 0; }\n"],
      ["apps/cloud/services/demo/src/styles/app.css", ".list > * + * { margin: 0; }\n"],
    ] as const) {
      await mkdir(join(root, file, ".."), { recursive: true });
      await Bun.write(join(root, file), css);
    }
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    expect(findings.map(({ file, line }) => ({ file, line }))).toEqual([{ file: "packages/ui/src/styles/lists.css", line: 5 }]);
    expect(findings[0]?.message).toContain(".list > * + *");
    expect(findings[0]?.message).toContain(":not(:first-child)");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
