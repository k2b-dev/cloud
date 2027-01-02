import { expect, test } from "bun:test";
import { drawItalics, SUB_REGEX } from "./inline-syntax";
import { inlineMathPattern } from "./math-syntax";

// Safari before 16.4 reads no lookbehind. Each expression without one finds what the one with it found.
const sub = /(?<!~)~(?!~)([^~\s]+)~(?!~)/g;
const math = /(?<!\$)\$(?!\$)([^\n$]+)\$(?!\$)|\\\(((?:(?!\\\()[^)\n])*?)\\\)/g;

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

/** Every way a caller can use an expression: one by one, all at once, in place, as a question, and as a separator. */
const uses = (expression: RegExp, text: string) => {
  const places = (found: RegExpExecArray) => ({ at: found.index, end: found.index + found[0].length, groups: [...found] });
  const oneByOne = [];
  expression.lastIndex = 0;
  for (let found = expression.exec(text); found; found = expression.exec(text))
    oneByOne.push({ ...places(found), next: expression.lastIndex });
  const after = expression.lastIndex;
  const all = [...text.matchAll(expression)].map(places);
  const replaced = text.replace(expression, "<$1|$2>");
  const match = text.match(expression);
  const asked = expression.test(text);
  const next = expression.lastIndex;
  expression.lastIndex = 0;
  return { oneByOne, after, all, replaced, match, asked, next, search: text.search(expression), split: text.split(expression) };
};

const same = (now: RegExp, was: RegExp, texts: string[]) => {
  expect(now.flags).toBe(was.flags);
  for (const text of texts) expect({ text, ...uses(now, text) }).toEqual({ text, ...uses(was, text) });
};

test("finds the same subscripts", () => {
  same(SUB_REGEX, sub, [
    "~a~",
    "~~a~",
    "~a~~",
    "~~a~~",
    "~a~b~",
    "~a~~b~",
    "~a~ ~b~",
    "\\~a~",
    "~é~",
    "~😀~",
    "~a\nb~",
    "~",
    ...oddTexts(["~", "~~"]),
  ]);
});

test("finds the same formulas", () => {
  same(inlineMathPattern(), math, [
    ...["$a$", "$$a$", "$a$$", "$$a$$", "$a$b$", "$a$$b$", "$a$ $b$", "\\$a$", "$é$", "$a\nb$", "$"],
    ...["\\(a\\)", "\\\\(a\\)", "\\(a\\(b\\)", "\\(\\)", "$\\(a\\)$", ...oddTexts(["$", "$$", "\\(", "\\)"])],
  ]);
});

test("finds the same words in italics", () => {
  for (const text of ["*a*", "**a*", "*a**", "***a*", "*a*b*", "*a* *b*", "* a *", "*a\nb*", "*😀*", "*$1*", ...oddTexts(["*", "**"])])
    expect({ text, drawn: drawItalics(text) }).toEqual({ text, drawn: text.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, "<em>$1</em>") });
});
