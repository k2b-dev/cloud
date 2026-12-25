import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { registerSsrTestPlugin } from "../../../../packages/ui/test/ssr-test-plugin";
import { categories } from "../frame/categories";
import { siteMessages, toolMessages } from "../frame/messages";
import { locales, siteFor } from "../site";

registerSsrTestPlugin({ dev: true, rootDir: tmpdir() });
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
