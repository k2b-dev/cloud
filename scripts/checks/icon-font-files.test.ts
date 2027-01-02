import { expect, test } from "bun:test";
import { importsIconFont, leavesIconFontOut } from "./icon-font-files";

test("knows the stylesheets that take in the icon preset", () => {
  for (const css of ['@import "@k2b/ui/icons/tabler.css";', "@import '@k2b/ui/global.css';", '@import url("@k2b/ui/elements.css");'])
    expect(importsIconFont(css), css).toBe(true);
  for (const css of ['@import "@k2b/ui/v2.css";', '/* @import "@k2b/ui/icons/tabler.css"; */', ".ti { color: red }"])
    expect(importsIconFont(css), css).toBe(false);
});

test("a build leaves the font out only when it names the files as external", () => {
  expect(leavesIconFontOut('Bun.build({ entrypoints, external: ["./tabler-icons-*.woff2"] })')).toBe(true);
  expect(leavesIconFontOut('Bun.build({ entrypoints, external: ["solid-js"] }); // ./tabler-icons-*.woff2')).toBe(false);
  expect(leavesIconFontOut("Bun.build({ entrypoints })")).toBe(false);
});
