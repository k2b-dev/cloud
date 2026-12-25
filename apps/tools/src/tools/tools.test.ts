import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import "../test-ssr";
import { categories } from "../frame/categories";
import { siteMessages, toolMessages } from "../frame/messages";
import { locales, siteFor } from "../site";

const { tools } = await import(".");

test("every folder with a tool stands in the list once, under its own name", () => {
  const folders = readdirSync(import.meta.dir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  expect(tools.map((tool) => tool.id).toSorted()).toEqual(folders.map((folder) => folder.name).toSorted());
  for (const { id } of tools) expect(id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
});

test("every tool has its category, its texts and its keywords", () => {
  for (const tool of tools) {
    expect(categories.map((category) => category.id)).toContain(tool.category);
    expect(tool.icon, tool.id).not.toStartWith("ti");
    expect(tool.keywords.length, tool.id).toBeGreaterThan(0);
    for (const locale of locales) {
      expect(tool.text[locale].name.trim(), tool.id).not.toBe("");
      expect(tool.text[locale].description, tool.id).toEndWith(".");
    }
  }
});

// An icon the font does not have shows as nothing, and leaves the room around it behind.
test("every icon the site names is in the icon font", () => {
  const font = readFileSync(new URL(import.meta.resolve("@k2b/ui/icons/tabler.css")), "utf8");
  const source = resolve(import.meta.dir, "..");
  const named = new Set<string>();
  for (const file of new Bun.Glob("**/*.{ts,tsx}").scanSync(source)) {
    if (/\.test\.tsx?$/.test(file)) continue;
    const code = readFileSync(resolve(source, file), "utf8");
    // `icon="x"`, `icon: "x"` and both sides of `icon={a ? "x" : "y"}`
    for (const [value] of code.matchAll(/\bicon\s*[=:]\s*(?:"[^"]*"|\{[^}]*\})/g))
      for (const [, name] of value.matchAll(/"([^"]*)"/g)) named.add(name!);
    for (const [, name] of code.matchAll(/\bti-([a-z0-9-]+)/g)) named.add(name!);
  }
  expect(named.size).toBeGreaterThan(30);
  expect([...named].filter((name) => !font.includes(`.ti-${name}:before`))).toEqual([]);
});

test("what a page knows about the site is plain data in its own language", () => {
  const site = siteFor(tools, "de", "qr");
  expect(JSON.parse(JSON.stringify(site))).toEqual(site);
  expect(site.tools.find((tool) => tool.id === "color")?.name).toBe("Farben");
});

test("the words of the frame are complete in German", () => {
  for (const catalog of [siteMessages, toolMessages]) {
    expect(catalog.locales).toContain("de");
    expect(catalog.check()).toEqual([]);
  }
  expect(siteMessages.resolve(["de"]).t.matchingTools({ count: 2 })).toBe("2 passende Werkzeuge");
  expect(siteMessages.resolve(["en"]).t.matchingTools({ count: 1 })).toBe("1 matching tool");
});
