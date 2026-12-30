import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dependsOnEveryElement, rule } from "./css-page-wide-rules";

test("refuses + and ~ with no name on either side, at any depth of a selector", () => {
  for (const selector of [
    ".week > * + *",
    ".k2b-ui :where(.list) > :not([hidden]) ~ :not([hidden])",
    ".prose :where(h2 + *):not(:where(.plain, .plain *))",
    ".tick > input:checked + *",
    ".section:not([data-floating], :not(.notice, .guidance) ~ *) > .body",
    ".a, .b > * + *",
    ".notes li > p:first-child ~ :not(p)",
    ".fields + :not(.foot)",
    ".a > * + *::before",
    '.text [class~="marked"] span:not([class~="marked"])',
    '.prose :where(p):not(:where([class~="plain"], [class~="plain"] *))',
  ]) {
    expect([selector, dependsOnEveryElement(selector)]).toEqual([selector, true]);
  }
});

test("accepts a name on one side, and a child that asks for its own place", () => {
  for (const selector of [
    ".week > :where(:not(:first-child))",
    ":where(.k2b-ui .list > :not([hidden])):not(:nth-child(1 of :not([hidden])))",
    ".section:not([data-floating]):where(:nth-child(1 of :not(.notice)):nth-last-child(1 of :not(.notice)))",
    ".tick > input + .ti",
    ".tick > input + :where(.ti)",
    ".shell > .main ~ *",
    ".a ~ :not(.b)",
    ".prose :where(h2 + :is(p, ul))",
    ".a:has(~ :not(.b))",
    ".a > *",
    ".prose :where(p):not(:where(.plain, .plain *))",
    '.v2 :where([class^="k2-"]) > .a',
    '.v2 :where([class^="k2-"])::before',
    '.text span:not([class~="marked"])',
  ]) {
    expect([selector, dependsOnEveryElement(selector)]).toEqual([selector, false]);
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
