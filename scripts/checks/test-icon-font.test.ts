import { expect, test } from "bun:test";
import { findPartialIconFonts } from "./test-icon-font";

test("finds a fixture that serves one file of the icon font, or the font of the npm package", () => {
  for (const line of [
    "const font = icons.match(/url\\((\\.\\/[^)\"']+\\.woff2)[^)]*\\)/)?.[1];",
    "const font = /tabler-icons-[\\w-]+\\.woff2/.exec(icons)![0];",
    'icons.replace(/\\.\\/tabler-icons-[\\w-]+\\.woff2(\\?[^)]*)?/, "/tabler-icons.woff2");',
    'const dist = resolve(ui, "node_modules/@tabler/icons-webfont/dist");',
  ])
    expect(findPartialIconFonts(`const icons = await read("tabler.css");\n${line}\n`), line).toEqual([2]);
});

test("leaves a fixture alone that serves every file, and other fonts", () => {
  for (const source of [
    'const css = iconSheet();\nif (path.startsWith("/icon-font/")) return iconFontFile(path);\n',
    'const css = read("tabler.css").replace(/url\\(\\.\\/([^)]+\\.woff2)\\)/g, "url(/ui/$1)");\n',
    'const onest = read("onest.css").match(/url\\((\\.\\/[^)]+\\.woff2)\\)/)?.[1];\n',
  ])
    expect(findPartialIconFonts(source), source).toEqual([]);
});
