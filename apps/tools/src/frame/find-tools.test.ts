import { expect, test } from "bun:test";
import "../test-ssr";
import { locales, siteFor } from "../site";
import { findTools } from "./find-tools";

const { tools } = await import("../tools");

const entries = ["qr code link wifi", "password kennwort memorable", "uuid identifier", "color hex rgb"];
const find = (search: string) => findTools(search, entries, (entry) => entry);

test("a search finds the tools whose text holds every word, not every tool with a few of its letters", () => {
  expect(find("uuid")).toEqual(["uuid identifier"]);
  expect(find("WiFi  qr")).toEqual(["qr code link wifi"]);
  expect(find("  ")).toEqual(entries);
});

test("a typo still finds its tool through the fuzzy matches", () => {
  expect(find("pasword")[0]).toBe("password kennwort memorable");
});

test("a search without any match finds nothing", () => {
  expect(find("zzzzzzzzzzzz")).toEqual([]);
});

test("the names and keywords of both languages find every tool on a page in either language", () => {
  for (const locale of locales)
    for (const { id, text, keywords } of tools)
      for (const word of [text.de.name, text.en.name, ...keywords])
        expect(
          findTools(word, siteFor(tools, locale).tools, (tool) => tool.words).map((tool) => tool.id),
          word,
        ).toContain(id);
});
