import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { registerSsrTestPlugin } from "../../../../packages/ui/test/ssr-test-plugin";
import { siteFor } from "../site";
import { findTools } from "./find-tools";

registerSsrTestPlugin({ dev: true, rootDir: tmpdir() });
const { tools } = await import("../tools");

const find = (search: string, locale: "de" | "en" = "de") =>
  findTools(search, siteFor(tools, locale).tools, (tool) => tool.words).map((tool) => tool.id);

test("a search finds the tools whose text holds every word, not every tool with a few of its letters", () => {
  expect(find("qr code")).toEqual(["qr"]);
  expect(find("hsl")).toEqual(["color"]);
  expect(find("  ")).toHaveLength(tools.length);
});

test("names and keywords of both languages find a tool on a page in either language", () => {
  for (const locale of ["de", "en"] as const) {
    for (const word of ["Farben", "Colors", "farbe", "palette"]) expect(find(word, locale), word).toEqual(["color"]);
    for (const word of ["QR-Code", "WLAN", "wifi", "Kontakt", "contact"]) expect(find(word, locale), word).toEqual(["qr"]);
  }
});

test("a typo still finds its tool through the fuzzy matches", () => {
  expect(find("palete")[0]).toBe("color");
});

test("a search without any match finds nothing", () => {
  expect(find("zzzzzzzzzzzz")).toEqual([]);
});
