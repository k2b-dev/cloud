import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareSheet, rulesForPage } from "../src/_internal/first-styles";
import { catalogSheet, classWays, writeFirstStyles } from "./first-styles";

/** The rules of `css` for a page that holds exactly these classes. */
const rules = (css: string, classes: string, html = "") =>
  rulesForPage([prepareSheet(catalogSheet(css, "/public/app/app.css"))], new Set(classes.split(" ").filter(Boolean)), html);

test.each([
  ["a", []],
  ["[class*='ti-']", []],
  [".a", [["a"]]],
  [".a.b > .c", [["a", "b", "c"]]],
  [".a, .b", [["a"], ["b"]]],
  // One selector without a class is enough to match.
  [".a, main", []],
  [
    ".a:is(.b, .c) .d",
    [
      ["a", "b", "d"],
      ["a", "c", "d"],
    ],
  ],
  [".a:is(.b, [open])", [["a"]]],
  [":where(.a) :has(> .b)", [["a", "b"]]],
  // What a page does not have cannot be needed.
  [".a:not(.b)", [["a"]]],
  ["html:not(.dark)", []],
  [".a:nth-child(2 of .b)", [["a"]]],
  [".a::before", [["a"]]],
  [".md\\:hidden", [["md:hidden"]]],
  [".w-1\\/2.\\31 st", [["w-1/2", "1st"]]],
  [".a:is(", []],
])("%s needs %j", (selector, ways) => {
  expect(classWays({ selector })).toEqual(ways);
});

test("keeps every rule that can match, in the order and the groups of the sheet", () => {
  const css = `
    @layer base, utilities;
    @property --gap { syntax: "<length>"; inherits: false; initial-value: 0px }
    :root { --ink: black }
    @font-face { font-family: Text; src: url("./text.woff2") }
    @keyframes turn { to { rotate: 1turn } }
    @layer utilities {
      .flex { display: flex }
      .grid { display: grid }
      @media (width >= 48rem) { .md\\:hidden { display: none } .md\\:block { display: block } }
      @container (width > 10rem) { .wide { gap: 1rem } }
    }
    @supports (display: grid) { @media print { .flex { color: black } } }
    .flex:has(.grid) { gap: 0 }
    .late { color: red }`;
  const always =
    '@layer base, utilities;@property --gap{syntax:"<length>";inherits:false;initial-value:0px}:root{--ink:black}@font-face{font-family:Text;src:url("/public/app/text.woff2")}@keyframes turn{to{rotate:1turn}}';
  expect(rules(css, "flex md:hidden")).toBe(
    `${always}@layer utilities{.flex{display:flex}@media (width >= 48rem){.md\\:hidden{display:none}}}@supports (display: grid){@media print{.flex{color:black}}}`,
  );
  // The layer stays as an empty block, because its place counts.
  expect(rules(css, "late")).toBe(`${always}@layer utilities{}.late{color:red}`);
  expect(rules(css, "flex grid")).toContain(".flex:has(.grid){gap:0}");
  expect(rules(css, "")).toBe(`${always}@layer utilities{}`);
});

test("keeps a rule whose nested rules also match outside it", () => {
  expect(rules(".a { color: red; .b & { color: blue } }", "b")).toBe("");
  expect(rules(".a { color: red; .b & { color: blue } }", "a")).toBe(".a{color:red;.b &{color:blue}}");
  expect(rules(".a { :not(&) { color: blue } }", "")).toBe(".a{:not(&){color:blue}}");
  expect(rules(".a { :is(&, .b) em { color: blue } }", "b")).toBe(".a{:is(&, .b) em{color:blue}}");
});

test("sends a font file of icons only for a page that draws one of its icons", () => {
  const css = `
    @font-face { font-family: Icons; src: url(/one.woff2); unicode-range: U+EA00-EAFF }
    @font-face { font-family: Icons; src: url(/two.woff2); unicode-range: U+EB00, U+EC00-ECFF }
    @font-face { font-family: Text; src: url(/text.woff2); unicode-range: U+0-FF, U+E000 }
    .ti-star::before { content: "\\eb00" }`;
  const files = (classes: string, html = "") => [...rules(css, classes, html).matchAll(/url\(\/(\w+)/g)].map(([, name]) => name);
  expect(files("")).toEqual(["text"]);
  expect(files("ti-star")).toEqual(["two", "text"]);
  // Written into the page itself, as a sign or as its number.
  expect(files("", "<b>\u{ea10}</b>")).toEqual(["one", "text"]);
  expect(files("", "&#xec01;&#60000;")).toEqual(["one", "two", "text"]);
});

test("can stand inside a page: addresses count from the sheet, and no value ends the styles", () => {
  const css = `a { background: url(img/x.png) } b { background: url("../y.svg#i") } i { background: url(data:image/png;base64,AA==) } u { --x: "</style>" }`;
  expect(rules(css, "")).toBe(
    `a{background:url(/public/app/img/x.png)}b{background:url("/public/y.svg#i")}i{background:url(data:image/png;base64,AA==)}u{--x:"<\\/style>"}`,
  );
});

test("a build leaves out a sheet that cannot stand inside a page, and only Core describes the shared ones", async () => {
  const dist = await mkdtemp(join(tmpdir(), "cloud-first-styles-"));
  try {
    for (const id of ["core", "notes", "other"]) await mkdir(join(dist, "public", id), { recursive: true });
    await Bun.write(join(dist, "public/tabler-icons.css"), ".ti{color:red}");
    await Bun.write(join(dist, "public/global.css"), ".a{color:red}");
    await Bun.write(join(dist, "public/core/app.css"), ".b{color:red}");
    await Bun.write(join(dist, "public/notes/app.css"), ".c{color:red}");
    await Bun.write(join(dist, "public/other/app.css"), '@import "https://example.com/x.css";');
    const catalog = async (id: string) => {
      await writeFirstStyles(dist, id, "sha-1");
      const { release, sheets } = JSON.parse(await readFile(join(dist, "first-styles.json"), "utf8"));
      return { release, sheets: Object.keys(sheets) };
    };
    expect(await catalog("core")).toEqual({
      release: "sha-1",
      sheets: ["/public/tabler-icons.css", "/public/global.css", "/public/core/app.css"],
    });
    expect(await catalog("notes")).toEqual({ release: "sha-1", sheets: ["/public/notes/app.css"] });
    expect(await catalog("other")).toEqual({ release: "sha-1", sheets: [] });
  } finally {
    await rm(dist, { recursive: true, force: true });
  }
});
