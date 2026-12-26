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

/** Every way to add, change or leave out one letter of a word. */
const nearby = (word: string) =>
  [..."abcdefghijklmnopqrstuvwxyzäöüß"].flatMap((letter) =>
    Array.from({ length: word.length + 1 }, (_, at) => [
      word.slice(0, at) + letter + word.slice(at),
      ...(at < word.length ? [word.slice(0, at) + letter + word.slice(at + 1), word.slice(0, at) + word.slice(at + 1)] : []),
    ]).flat(),
  );
const shortWords = (text: string) => text.toLowerCase().match(/(?<![\p{L}\p{N}])[\p{L}\p{N}]{1,3}(?![\p{L}\p{N}])/gu) ?? [];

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
    expect(find(locale, "convrt")).toContain("image-converter");
    for (const { id, text } of tools)
      if (text[locale].name.length >= 5)
        for (const typed of mistakes(text[locale].name)) expect(find(locale, typed), `${locale} ${typed}`).toContain(id);
  }
});

test("no word finds a tool through a short word it is one letter away from", () => {
  for (const locale of locales) {
    // the catalog with nothing but the words of up to three letters, such as "and" and "und"
    const short = siteFor(tools, locale).tools.map((tool) => ({ ...tool, name: "", words: shortWords(tool.words).join(" ") }));
    const typed = new Set(short.flatMap((tool) => tool.words.split(" ").flatMap(nearby)));
    expect(typed.size).toBeGreaterThan(1000);
    for (const word of typed)
      if (word !== "") expect(findTools(word, short), `${locale} ${word}`).toEqual(short.filter((tool) => tool.words.includes(word)));
  }
});

test("nonsense finds nothing", () => {
  for (const locale of locales) for (const word of nonsense) expect(find(locale, word), `${locale} ${word}`).toEqual([]);
});
