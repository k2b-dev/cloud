import { expect, test } from "bun:test";
import { scrub } from "../inputs/markdown/active-formats";
import { functionNames } from "./color";
import { hasWord, signParts } from "./words";

// Safari before 16.4 reads no lookbehind. Each expression without one finds what the one with it found.

/** The same odd texts on every run: short rows of the signs that matter, letters of several alphabets, emoji and line breaks. */
const oddTexts = (signs: string[], count = 4000): string[] => {
  let seed = 7493;
  const below = (limit: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed >> 8) % limit;
  };
  const all = [...signs, ...signs, "a", "b", "A", "ab", "é", "ß", "я", "漢", "1", "_", "-", " ", "\n", "\\", "😀", "\u0301"];
  return Array.from({ length: count }, () => Array.from({ length: below(14) + 1 }, () => all[below(all.length)]).join(""));
};

const same = <T>(texts: string[], now: (text: string) => T, was: (text: string) => T) => {
  for (const text of texts) expect({ text, found: now(text) }).toEqual({ text, found: was(text) });
};

test("the names of the functions in a colour", () => {
  same(
    [
      "",
      "(",
      "a(",
      "-a(b(",
      "rgb(1, 2)",
      "color-mix(in srgb, var(--a) 78%, var(--b))",
      "a (b)",
      "((",
      "é(",
      "a1b(",
      ...oddTexts(["(", ")", "-"]),
    ],
    functionNames,
    (text) => [...text.matchAll(/(?<![a-z-])([a-z-]*)\(/gi)].map((match) => match[1] ?? ""),
  );
});

test("the parts of a technical value", () => {
  same(
    ["a", "/", "//a//", "https://example.org/a?b=c", "a.b..c", "é@ß", "a\n/b", "😀/😀", ...oddTexts(["/", ".", "@", "="])],
    signParts,
    (text) => text.split(/(?<=[/.?&=#:,;_@+-])(?=[^/.?&=#:,;_@+-])/),
  );
  expect(signParts("")).toEqual([]);
});

test("a word of its own", () => {
  same(
    ["ab", "xab ab", "ab ab", "abcde", "éab", "éab ab", "(ab)", "AB", "1ab", "_ab", "😀ab", "ab\nab", ...oddTexts(["ab", " ", "b"])],
    (text) => hasWord(text, "ab"),
    (text) => new RegExp("(?<![\\p{L}\\p{N}])ab\\p{L}{0,3}(?![\\p{L}\\p{N}])", "iu").test(text),
  );
});

test("inline code and the addresses of links in the formats at the caret", () => {
  same(
    ["`a`", "``a`", "`a``", "``a`b``", "```", "`a` `b`", "`a`b`", "\\`a`", "`a\nb`", "`😀`", "[a](b)", ...oddTexts(["`", "``", "](", ")"])],
    scrub,
    (text) =>
      text
        .replace(/(?<!`)(`+)(?!`)([^\n]+?)\1(?!`)/g, (match) => " ".repeat(match.length))
        .replace(/\]\(([^)\n]*?)\)/g, (match) => " ".repeat(match.length)),
  );
});
