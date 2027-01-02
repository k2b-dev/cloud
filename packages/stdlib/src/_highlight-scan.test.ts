import { expect, test } from "bun:test";
import { labelPattern, replaceCodeSpans, replaceLabels } from "./_highlight-scan";

// Safari before 16.4 reads no lookbehind. Each scan without one finds what the expression with it found.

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

const same = (texts: string[], now: (text: string) => string, was: (text: string) => string) => {
  for (const text of texts) expect({ text, drawn: now(text) }).toEqual({ text, drawn: was(text) });
};

test("finds the same inline code", () => {
  same(
    ["`a`", "``a`", "`a``", "``a`b``", "```", "`a` `b`", "`a`b`", "\\`a`", "`a\nb`", "`😀`", "`a`````b`", ...oddTexts(["`", "``"])],
    (text) => replaceCodeSpans(text, (ticks, content) => `<${ticks}|${content}>`),
    (text) => text.replace(/(?<!`)(`+)(?!`)([^\n]+?)\1(?!`)/g, (_match, ticks: string, content: string) => `<${ticks}|${content}>`),
  );
});

test("finds the same labels, also side by side, inside each other and beside other alphabets", () => {
  for (const labels of [["a"], ["a", "ab", "a b"], ["a a"], ["ß", "@a", ".a"], ["😀", "b😀"], ["a.", "a"]]) {
    const pattern = labelPattern(new Set(labels))!;
    const escaped = [...labels].sort((a, b) => b.length - a.length).map((label) => label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const before = new RegExp(`(?<![\\p{L}\\p{N}_])(${escaped.join("|")})(?![\\p{L}\\p{N}_])`, "gu");
    same(
      [
        "a",
        "a a",
        "a b a b",
        "aa a",
        "ba a a",
        "éa a",
        "a\na",
        "a_a",
        "😀a",
        "b😀😀",
        "@a@a",
        "a a a a",
        ...oddTexts(["a", " ", "@", "."]),
      ],
      (text) => replaceLabels(text, pattern, (label) => `<${label}>`),
      (text) => text.replace(before, (label) => `<${label}>`),
    );
  }
});
