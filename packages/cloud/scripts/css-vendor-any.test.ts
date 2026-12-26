import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { dropVendorAnyCopies, dropVendorAnyCopiesIn, vendorCopyMayGo } from "./css-vendor-any";
import tailwind from "./tailwind";

const triple = (args: string, body = "color:red") => `.x:-webkit-any(${args}){${body}}.x:-moz-any(${args}){${body}}.x:is(${args}){${body}}`;

describe("dropVendorAnyCopies", () => {
  test("keeps only the :is() copy of a rule whose arguments are as specific as a class", () => {
    expect(dropVendorAnyCopies(triple(".a,.b"))).toBe(".x:is(.a,.b){color:red}");
    expect(dropVendorAnyCopies(triple("[open],:focus-visible"))).toBe(".x:is([open],:focus-visible){color:red}");
    for (const args of [
      "#a,*:hover",
      ":not(.a)",
      ":not(.a.b)",
      "[data-x=y i]",
      "[a],.b",
      '[a="v"],.b',
      "[a|='v'],.b",
      "[x=--a],.b",
      "[x=-a],.b",
      "[x=_a],.b",
      "[--x=a],.b",
      ":lang(ar),.b",
      ":not(:hover,.a)",
    ])
      expect(dropVendorAnyCopies(triple(args))).toBe(`.x:is(${args}){color:red}`);
    expect(dropVendorAnyCopies(triple("h2,.b"))).toBe(".x:is(h2,.b){color:red}");
    expect(dropVendorAnyCopies(triple(":is(:first-child,:where(.a)),[dir=rtl]"))).toBe(
      ".x:is(:is(:first-child,:where(.a)),[dir=rtl]){color:red}",
    );
  });

  test("keeps every copy where the vendor copy is more specific than :is()", () => {
    // :-webkit-any(h2, h3) counts as a class in WebKit and Blink, :is(h2, h3) as a tag: the vendor copy wins over a class rule
    for (const args of ["h2,h3", "solid-island,solid-client", ":where(.a),b", "::before", ""])
      expect(dropVendorAnyCopies(triple(args))).toBe(triple(args));
    const mixed = ".a:-webkit-any(.b,.c) :-webkit-any(th,td){color:red}.a:is(.b,.c) :is(th,td){color:red}";
    expect(dropVendorAnyCopies(mixed)).toBe(mixed);
  });

  test("keeps every copy with an argument that is not one compound selector, which Blink's :-webkit-any() reads otherwise", () => {
    for (const args of [
      "#a>.b,.c",
      ".a .b,.c",
      ".a||.b,.c",
      ":is(.a .b),.c",
      ":not(:is(.a .b)),.c",
      ":has(.a),.c",
      ":has(> .a),.c",
      ":is(th,:has(#a)),td",
    ])
      expect(dropVendorAnyCopies(triple(args))).toBe(triple(args));
  });

  test("keeps every copy where a browser might read an argument of :is() differently or drop it", () => {
    // `:is()` forgives `#ignored::before` and drops it, so `:is(:is(th, #ignored::before), td)` weighs a tag, not an id
    for (const args of [
      ":is(th,#ignored::before),td",
      "th:before,.b",
      ":-moz-focusring,.b",
      ":matches(.a),.b",
      ":open,.b",
      ":popover-open,.b",
      ":dir(ltr),.b",
      ":is(th,#ignored:nth-child(bogus)),td",
      ":nth-child(2),.b",
      ":hover(.a),.b",
      ":not(:nth-child(2)),.b",
      ":not(:open),.b",
      ":not(),.b",
      ":has(:has(.a)),.b",
      ":has(:not(:has(.a))),.b",
      ":has(),.b",
      ">.a,.b",
      ':lang("ar"),.b',
      ":lang(zh-Hant),.b",
      ":lang(ar,he),.b",
      "[data-x=y s],.b",
      '[x="y"s],.b',
      "[x=y \\73],.b",
      "[x=y s/**/],.b",
      '[x="a\\"b"],.b',
      "[x=y  i],.b",
      '[a|="v" I],.b',
      "[x=1],.b",
      "[x=-1],.b",
      "[x=-],.b",
      "[1x=a],.b",
      ":is(th,#1a),td",
      ".-1,.b",
      "#a*,.b",
      "a*,.b",
      "*a,.b",
      " .a,.b",
      // a separator that is no CSS whitespace: the browser drops `#a<VT>` from `:is()`
      ":is(th,#a\u000b),td",
      "th,#a\u000b,td",
      "#a\u00a0,.b",
      ".a,\ufeff.b",
      ".a\u2003,.b",
      // a line break in a quoted value: a bad string the browser drops from `:is()`
      ':is(th,#a[x="\n]"]\n,td),td',
      '[x="a\nb"],.b',
      "[x='a\rb'],.b",
      '[x="a\r\nb"],.b',
      "[x='a\fb'],.b",
      // `--` alone: an identifier only since a later change to CSS Syntax
      ".--,.b",
      ":focus-visible-x,.b",
      "ns|a,.b",
      "*|a,.b",
      "[ns|a],.b",
    ])
      expect(dropVendorAnyCopies(triple(args))).toBe(triple(args));
  });

  test("keeps the copy where :is() drops an argument whose attribute value is a number, not an identifier", () => {
    // `[x=-1]` is no valid selector, so `:is(th, #a[x=-1])` weighs a tag, while `:-webkit-any()` weighs a class
    const css = ".x:-webkit-any(:is(th,#a[x=-1]),td){color:red}.x:is(:is(th,#a[x=-1]),td){color:red}th.x{color:blue}";
    expect(dropVendorAnyCopies(css)).toBe(css);
  });

  test("keeps every copy whose vendor function stands in a forgiving list, where it may match more than :is()", () => {
    // Chromium drops `:-moz-any(.a)` from the forgiving `:where()`, so the `:not()` around it matches every `.x`
    const twins = (wrap: string, args: string) =>
      ["-webkit-any", "-moz-any", "is"].map((name) => `${wrap.replace("%", () => `:${name}(${args})`)}{color:red}`).join("");
    for (const wrap of [
      ".x:not(:where(%))",
      ".x:not(:is(%))",
      ".x:not(.y, :where(%) .z)",
      ":not(:has(%)) .x",
      ".x:where(%)",
      ".x:is(%)",
      ".x:has(%)",
    ]) {
      const css = `.x{color:blue}${twins(wrap, ".a,.b")}`;
      expect(dropVendorAnyCopies(css)).toBe(css);
    }
    // under `:not()` alone, which forgives nothing, the copies still go
    expect(dropVendorAnyCopies(twins(".x:not(%)", ".a,.b"))).toBe(".x:not(:is(.a,.b)){color:red}");
    expect(dropVendorAnyCopies(twins(".x:not(.y, %)", ".a,.b"))).toBe(".x:not(.y, :is(.a,.b)){color:red}");
  });

  test("keeps every copy with a vendor function inside its arguments", () => {
    // Chromium drops the inner `:-moz-any(.a)` from `:where()`, so the vendor copy's `:not()` matches `.x.a`
    const css = ".x{color:blue}.x:-webkit-any(.b,:not(:where(:-moz-any(.a)))){color:red}.x:is(.b,:not(:where(:is(.a)))){color:red}";
    expect(dropVendorAnyCopies(css)).toBe(css);
    // also as Bun writes a nested `:is()`, each copy with its own vendor function inside
    const nested = [":-webkit-any", ":-moz-any", ":is"]
      .map((any) => `.x${any}(${any}(:first-child,:where(.a)),[dir=rtl]){color:red}`)
      .join("");
    expect(dropVendorAnyCopies(nested)).toBe(nested);
  });

  test("leaves a rule it cannot parse as written and goes on", () => {
    const broken = triple(":is(th,#ignored:),td");
    expect(dropVendorAnyCopies(broken + triple(".a,.b"))).toBe(`${broken}.x:is(.a,.b){color:red}`);
  });

  test("rewrites only real vendor pseudo-classes, never an attribute value", () => {
    const quoted = '[data-selector=":-webkit-any(.a)"]{color:red}[data-selector=":is(.a)"]{color:red}';
    expect(dropVendorAnyCopies(quoted)).toBe(quoted);
    const escaped = ".a\\:-webkit-any\\(\\.b\\){color:red}.a\\:is\\(\\.b\\){color:red}";
    expect(dropVendorAnyCopies(escaped)).toBe(escaped);
  });

  test("drops a vendor copy only for a later :is() copy with the same declarations in the same block", () => {
    for (const css of [
      ".x:-webkit-any(.a,.b){color:red}.x:is(.a,.b){color:blue}",
      ".x:-webkit-any(.a,.b){color:red}",
      ".x:is(.a,.b){color:red}.x:-webkit-any(.a,.b){color:red}",
      "@media print{.x:-webkit-any(.a,.b){color:red}}.x:is(.a,.b){color:red}",
    ])
      expect(dropVendorAnyCopies(css)).toBe(css);
    // a rebundled sheet interleaves the copies of neighbouring rules
    expect(
      dropVendorAnyCopies(
        ".x:-webkit-any(.a,.b){color:red}.y:-webkit-any(.a,.b){color:blue}.x:-moz-any(.a,.b){color:red}.y:-moz-any(.a,.b){color:blue}.x:is(.a,.b){color:red}.y:is(.a,.b){color:blue}",
      ),
    ).toBe(".x:is(.a,.b){color:red}.y:is(.a,.b){color:blue}");
    expect(dropVendorAnyCopies(`@media print{${triple(".a,.b")}}`)).toBe("@media print{.x:is(.a,.b){color:red}}");
  });
});

describe("dropVendorAnyCopiesIn", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "cloud-css-vendor-any-"));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  test("rewrites every stylesheet below the directory and nothing else", async () => {
    await mkdir(join(directory, "mail"));
    await writeFile(join(directory, "global.css"), triple(".a,.b"));
    await writeFile(join(directory, "mail", "app.css"), triple(".a,.b"));
    await writeFile(join(directory, "mail", "notes.txt"), triple(".a,.b"));
    await dropVendorAnyCopiesIn(directory);
    expect(await readFile(join(directory, "global.css"), "utf8")).toBe(".x:is(.a,.b){color:red}");
    expect(await readFile(join(directory, "mail", "app.css"), "utf8")).toBe(".x:is(.a,.b){color:red}");
    expect(await readFile(join(directory, "mail", "notes.txt"), "utf8")).toBe(triple(".a,.b"));
  });
});

// The guard: Bun still lowers every :is() rule into vendor copies, and the shipped sheets keep only those that can win.
// A vendor copy that stays is one that `dropVendorAnyCopies` may not drop, never one whose `:is()` copy it missed.
const root = resolve(import.meta.dir, "../../..");
test.each([
  ["global.css", resolve(root, "packages/cloud/src/styles/global.css"), [tailwind]],
  ["v2.css", resolve(root, "packages/cloud/src/styles/v2-page.css"), []],
] as const)(
  "the shipped %s keeps no vendor copy of an :is() rule that cannot win",
  async (_name, entry, plugins) => {
    const build = await Bun.build({ entrypoints: [entry], minify: true, plugins: [...plugins] });
    if (!build.success) throw new AggregateError(build.logs, `Could not build ${entry}`);
    const css = await build.outputs[0]!.text();
    const vendor = (text: string) => text.match(/[^{}]*:-(?:webkit|moz)-any\([^{]*\{/g) ?? [];
    const shipped = dropVendorAnyCopies(css);
    // without vendor copies from Bun none may stay; with them at most a third. On 2026-12-04 the production sheets went
    // from 4132 to 1324 (global) and from 1886 to 500 (v2): copies with a combinator, `:has()`, a tag-only group, a
    // forgiving list around them or a vendor function inside them stay.
    expect(3 * vendor(shipped).length).toBeLessThanOrEqual(vendor(css).length);
    expect(vendor(shipped).filter((rule) => vendorCopyMayGo(rule.slice(0, -1)))).toEqual([]);
  },
  60_000,
);
