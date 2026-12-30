import { expect, spyOn, test } from "bun:test";
import { Lexer, Marked } from "marked";
import { BlockTokenizer, blockLexer } from "./markdown-block-tokenizer";
import { findMarkdownInfoBlocks, markdownInfoBlocks, scanMarkdownInfoBlock } from "./markdown-info-blocks";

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

/** They look empty, but only spaces and tabs are nothing in Markdown. */
const BLANKS = ["\u00a0", "\u202f", "\u3000", "\ufeff", "\u2028", "\f", "\v"];
const QUOTE_LINES = [
  ["> [!recipe] Pancakes", ">\t[!tip]\tTab", "  > [!a]- Folded", "> > [!recipe] Nested", "- > [!recipe] In a list", "    > [!recipe] Code"],
  ["> Quote", ">", "> ", ">   more", "> - item", "> 1. one", "> > quoted", "> > > deep", "> > - item", "> > # Heading", "> > ```"],
  ["> ```", "> ## Heading", "> ---", "> ===", "> a | b", "> | --- | --- |", "> <div>", "> </div>", ">     code", ">\tcode", "> [x]: /url"],
  BLANKS.flatMap((blank) => [`>${blank}`, `> \`\`\`${blank}`, `> [!tip] Title${blank}`, `> [!tip]${blank}Title`]),
].flat();
const OTHER_LINES = [
  ["lazy line", "lazy", "", "", "", "   ", "\t", "- item", "- ", "-", "* a", "1. one", "2)", "  indented", "    code", "\tcode"],
  ["# Heading", "```", "~~~", "---", "- - -", "===", "--", "| a | b |", "|---|---|", "a | b", "--- | ---", ":::info Old", ":::"],
  ["<div>", "</div>", "<b>", "<!--", "-->", "<pre>", "</pre>", "[x]: /url", "[x]:", "'title", "\\", "\u2028x", "x\u2028"],
  BLANKS.flatMap((blank) => [blank, `\`\`\`${blank}`, `  \`\`\`${blank}`, `:::note Title${blank}`, `:::${blank}`]),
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
    const blocks = (lexer: Lexer) => lexer.blockTokens(source, lexer.tokens).map((token) => [token.type, token.raw]);
    const expected = blocks(marked);
    expect(blocks(own), `seed ${seed}: ${JSON.stringify(source)}`).toEqual(expected);
    lazy += expected.filter(([type, raw]) => type === "blockquote" && /\n(?! {0,3}>)./.test(`${raw}`)).length;
  }
  expect(lazy).toBeGreaterThan(500);
});

test.each([
  "> [!note] Box\n> - Item\nmore\n\nText",
  "> [!note] Box\n> - # Heading\nText",
  "> [!note] Box\n> - > Quote\n> more\nmore\n\nText",
  "> [!note] Box\n> - > # Heading\nText",
  "> [!note] Box\n> - > - Item\n>   > more\n> more\nmore\n\nText",
  "> [!note] Box\n> - > - # Heading\nText",
  "> [!note] Box\n> - > - Item\n> - # Heading\nText",
])("a box goes as far as its last list: %j", (source) => {
  const [quote] = new Lexer({ gfm: true }).lex(source);
  const [box, ...more] = findMarkdownInfoBlocks(source);
  expect(more).toEqual([]);
  expect(source.slice(0, box!.length).trimEnd()).toBe(quote!.raw.trimEnd());
});

test("a list that ends with a heading ends its quote, and the box below is found", () => {
  const source = "> - # Heading\n  Text\n> [!note] Box\n> Text";
  expect(findMarkdownInfoBlocks(source).map(({ from }) => from)).toEqual([source.indexOf("> [!note]")]);
});

test("the finder finds the boxes that a page draws", () => {
  const page = new Marked(markdownInfoBlocks());
  let drawn = 0;
  for (let seed = 1; seed <= 4_000; seed++) {
    const source = generated(seed);
    const boxes = page.lexer(source).flatMap((token) => (token.type === "markdownInfoBlock" ? [token.block] : []));
    expect(findMarkdownInfoBlocks(source), `seed ${seed}: ${JSON.stringify(source)}`).toEqual(boxes);
    for (const { from, ...box } of boxes) expect(scanMarkdownInfoBlock(source.slice(from)), `seed ${seed}`).toEqual(box);
    drawn += boxes.length;
  }
  expect(drawn).toBeGreaterThan(500);
});

test.each([
  ["a quote", (count: number) => "> [!a]\n".repeat(count)],
  ["a quote with a last line without a sign", (count: number) => `${"> [!a]\n".repeat(count)}word\n`],
  ["lines without a sign", (count: number) => `> [!a]\n${"word\n".repeat(count)}`],
  ["every other line without a sign", (count: number) => "> [!a]\nword\n".repeat(count / 2)],
  ["a list in a quote", (count: number) => `> [!a]\n> - item\n${"word\n".repeat(count)}`],
  ["a quote in a quote", (count: number) => `> [!a]\n${"> > word\n".repeat(count)}word\n`],
  ["a paragraph below", (count: number) => `> [!a]\n\n${"word\n".repeat(count)}`],
  ["a paragraph above", (count: number) => `${"word\n".repeat(count)}> [!a]\n`],
  ["a list above", (count: number) => `- item\n${"word\n".repeat(count)}\n> [!a]\n`],
  ["a quote in the older form", (count: number) => `:::note\n${"> [!a]\n".repeat(count)}:::\n> [!a]\n`],
])("the rules read a text line by line: %s", (_name, text) => {
  const source = text(300);
  const { blockquote, lheading, paragraph } = Lexer.rules.block.gfm;
  const spies = [blockquote, lheading, paragraph].map((rule) => spyOn(rule, "exec"));
  try {
    expect(findMarkdownInfoBlocks(source).length).toBeGreaterThan(0);
    const read = spies.flatMap((spy) => spy.mock.calls.map(([lines]) => lines));
    // A line comes with the one before it and the one after it.
    expect(Math.max(0, ...read.map((lines) => lines.split("\n").length))).toBeLessThanOrEqual(4);
    expect(read.length).toBeLessThanOrEqual(source.split("\n").length * 4);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});

test.each([
  [
    "quotes that go deeper",
    (depth: number) => Array.from({ length: depth }, (_, level) => `${"> ".repeat(level + 1)}word\nrest ${level}\n`).join(""),
  ],
  [
    "quotes that come back",
    (depth: number) => Array.from({ length: depth }, (_, level) => `${"> ".repeat(depth - level)}rest ${level}\n`).join("") + "rest\n",
  ],
])("a line without a sign is read once at each level of a quote: %s", (_name, text) => {
  const depth = 14;
  const source = `> [!note] Box\n\n${text(depth)}`;
  const rule = spyOn(Lexer.rules.block.gfm.blockquote, "exec");
  try {
    expect(findMarkdownInfoBlocks(source)).toHaveLength(1);
    const reads = new Map<string, number>();
    for (const [lines] of rule.mock.calls) reads.set(lines, (reads.get(lines) ?? 0) + 1);
    expect(reads.size).toBeGreaterThan(depth / 2);
    expect(Math.max(...reads.values())).toBeLessThanOrEqual(depth);
  } finally {
    rule.mockRestore();
  }
});
