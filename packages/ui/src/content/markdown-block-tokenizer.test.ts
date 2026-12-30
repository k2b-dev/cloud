import { expect, test } from "bun:test";
import { Lexer } from "marked";
import { BlockTokenizer, blockLexer } from "./markdown-block-tokenizer";
import { findMarkdownInfoBlocks, scanMarkdownInfoBlock } from "./markdown-info-blocks";

/** The same numbers for the same seed (mulberry32). */
const dice = (seed: number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
};

const QUOTE_LINES = [
  ["> [!recipe] Pancakes", ">\t[!tip]\tTab", "  > [!a]- Folded", "> > [!recipe] Nested", "- > [!recipe] In a list", "    > [!recipe] Code"],
  ["> Quote", ">", "> ", ">   more", "> - item", "> 1. one", "> > quoted", "> > > deep", "> > - item", "> > # Heading", "> > ```"],
  ["> ```", "> ## Heading", "> ---", "> ===", "> a | b", "> | --- | --- |", "> <div>", "> </div>", ">     code", ">\tcode", "> [x]: /url"],
].flat();
const OTHER_LINES = [
  ["lazy line", "lazy", "", "", "", "   ", "\t", "- item", "- ", "-", "* a", "1. one", "2)", "  indented", "    code", "\tcode"],
  ["# Heading", "```", "~~~", "---", "- - -", "===", "--", "| a | b |", "|---|---|", "a | b", "--- | ---", ":::info Old", ":::"],
  ["<div>", "</div>", "<b>", "<!--", "-->", "<pre>", "</pre>", "[x]: /url", "[x]:", "'title", "\\", "\u2028x", "x\u2028"],
].flat();

/** A few lines, most of them from a small choice, so the same ones meet in many orders. */
const generated = (seed: number): string => {
  const next = dice(seed);
  const pick = (all: readonly string[]) => all[Math.floor(next() * all.length)]!;
  const few = Array.from({ length: 7 }, () => pick(next() < 0.5 ? QUOTE_LINES : OTHER_LINES));
  const lines = Array.from({ length: 2 + Math.floor(next() * 12) }, () => pick(next() < 0.7 ? few : QUOTE_LINES));
  return lines.join("\n") + (next() < 0.5 ? "\n" : "");
};

test("blocks start and end where marked itself starts and ends them", () => {
  let lazy = 0;
  for (let seed = 1; seed <= 4_000; seed++) {
    const source = generated(seed);
    const marked = new Lexer({ gfm: true });
    const own = blockLexer(new BlockTokenizer());
    const blocks = (lexer: Lexer) =>
      lexer.blockTokens(source, lexer.tokens).map((token) => [token.type, token.raw, token.type === "blockquote" && token.text]);
    const expected = blocks(marked);
    expect(blocks(own), `seed ${seed}: ${JSON.stringify(source)}`).toEqual(expected);
    lazy += expected.filter(([type, raw]) => type === "blockquote" && /\n(?! {0,3}>)./.test(`${raw}`)).length;
  }
  expect(lazy).toBeGreaterThan(500);
});

test.each([
  ["a quote of openers", (count: number) => "> [!a]\n".repeat(count)],
  ["a quote of words", (count: number) => `> [!a]\n${"> word\n".repeat(count)}`],
  ["a quote of openers with a last line without a sign", (count: number) => `${"> [!a]\n".repeat(count)}word\n`],
  ["lines without a sign", (count: number) => `> [!a]\n${"word\n".repeat(count)}`],
  ["every other line without a sign", (count: number) => "> [!a]\nword\n".repeat(count / 2)],
  ["a list in a quote", (count: number) => `> [!a]\n> - item\n${"word\n".repeat(count)}`],
  ["a quote in a quote", (count: number) => `> [!a]\n${"> > word\n".repeat(count)}word\n`],
  ["deep quotes", (count: number) => `> [!a]\n\n${">".repeat(count)}word\nword\n`],
  ["a paragraph below", (count: number) => `> [!a]\n\n${"word\n".repeat(count)}`],
  ["a paragraph above", (count: number) => `${"word\n".repeat(count)}> [!a]\n`],
  ["a list above", (count: number) => `- item\n${"word\n".repeat(count)}\n> [!a]\n`],
  ["a quote in the older form", (count: number) => `:::note\n${"> [!a]\n".repeat(count)}:::\n> [!a]\n`],
])("finding the blocks takes time in proportion to the length: %s", (_name, text) => {
  const time = (count: number) => {
    const source = text(count);
    return Math.min(
      ...Array.from({ length: 3 }, () => {
        const start = performance.now();
        expect(findMarkdownInfoBlocks(source).length).toBeGreaterThan(0);
        scanMarkdownInfoBlock(source);
        return performance.now() - start;
      }),
    );
  };
  time(1_000);
  // Four times the text takes about four times as long, and sixteen times if every line makes the reader start again.
  expect(time(60_000) / Math.max(time(15_000), 1)).toBeLessThan(9);
});
