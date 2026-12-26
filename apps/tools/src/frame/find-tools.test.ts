import { expect, test } from "bun:test";
import "../test-ssr";
import { locales, siteFor } from "../site";
import { findTools } from "./find-tools";

const { tools } = await import("../tools");
const find = (locale: (typeof locales)[number], search: string) => findTools(search, siteFor(tools, locale).tools).map((tool) => tool.id);

const nonsense = [
  "asas",
  "xyzxyz",
  "qwertz",
  "asdfgh",
  "blubb",
  "fnord",
  "zzzz",
  "lkjhg",
  "mnbvc",
  "wuppdi",
  "tralala",
  "xylofon",
  "hokus",
  "schnick",
  "grmpf",
  "plopp",
  "ababab",
  "kikeriki",
  "trullala",
  "poiuzt",
];
/** Every way to leave out one letter of a name, to double one and to swap two neighbours. */
const mistakes = (name: string) =>
  [...name].flatMap((letter, at) => [
    name.slice(0, at) + name.slice(at + 1),
    name.slice(0, at) + letter + name.slice(at),
    ...(at + 1 < name.length ? [name.slice(0, at) + name[at + 1] + letter + name.slice(at + 2)] : []),
  ]);

test("a name finds its tool first, and the names and keywords of both languages find it in either", () => {
  for (const locale of locales)
    for (const { id, text, keywords } of tools) {
      expect(find(locale, text[locale].name)[0], text[locale].name).toBe(id);
      for (const word of [text.de.name, text.en.name, ...keywords]) expect(find(locale, word), `${locale} ${word}`).toContain(id);
    }
});

test("a tool with the words in its name stands before one that has them only in its description", () => {
  expect(find("en", "pass")[0]).toBe("password");
  expect(find("de", "pass")[0]).toBe("password");
  expect(find("de", "  ")).toEqual(tools.map((tool) => tool.id));
});

test("a small typing mistake in a name still finds its tool", () => {
  for (const locale of locales) {
    expect(find(locale, "pasword")[0]).toBe("password");
    expect(find(locale, "speedtst")).toEqual(["speedtest"]);
    expect(find(locale, "qr cod")[0]).toBe("qr");
    for (const { id, text } of tools)
      if (text[locale].name.length >= 5)
        for (const typed of mistakes(text[locale].name)) expect(find(locale, typed), `${locale} ${typed}`).toContain(id);
  }
});

test("nonsense finds nothing", () => {
  for (const locale of locales) for (const word of nonsense) expect(find(locale, word), `${locale} ${word}`).toEqual([]);
});
