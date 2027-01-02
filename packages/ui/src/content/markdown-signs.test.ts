import { expect, test } from "bun:test";
import { Lexer, Marked, Tokenizer } from "marked";
import { markdownInfoBlocks } from "./markdown-info-blocks";
import { markdownTokenizer, withSigns } from "./markdown-signs";

const PARTS = [
  ..."-*+>|",
  ...["- ", "- ", "* ", "+ ", "> ", "> ", "1. ", "10) ", "-  ", "-\t", "  ", "    ", "---", "- - -", "* * *", "_ _ _", "==="],
  ...["- - - ", "+ + ", "- > * ", "123456789. ", "1234567890. "],
  ...["a", "word", "# a", "```", "| a |", "| - |", "<div>", "[ ] ", "\n", "\n", "\n", "\n\n", "a\u2028b", "\u00a0"],
];

test("our own rule for the signs of lists and quotes reads the same text as marked", () => {
  const marked = new Marked({ gfm: true });
  const own = new Marked({ gfm: true }).setOptions({ tokenizer: markdownTokenizer() });
  let seed = 7488;
  const next = (below: number): number => {
    seed = (seed * 48271) % 2147483647;
    return seed % below;
  };
  for (let count = 0; count < 5000; count++) {
    const text = Array.from({ length: 2 + next(16) }, () => PARTS[next(PARTS.length)]).join("");
    // A tab in a quote has a test of its own below.
    if (/^ {0,3}>.*\t/m.test(text)) continue;
    expect(own.parse(text), JSON.stringify(text)).toBe(marked.parse(text) as string);
  }
  const { rules } = own.defaults.tokenizer!;
  expect(withSigns(rules)).toBe(rules);
});

const QUOTED = "> a|>|> |>b|> - a|> 1.|>     a|> > a|> [!note] a|> ```|> ---|> <div>|   > a|> \ta|>\ta|>\t- a|> \u00a0".split("|");
const LINES = [
  ...QUOTED,
  ..."a|  a|    a|| |\u00a0|- a|- > a|1. a|2.|---|===|```|# a|<br>|<div>|:::".split("|"),
  "> | a |",
  "> | - |",
  "| a |",
  "| - |",
];

test("our own rule for a quote reads the same lines as marked", () => {
  const { gfm, normal, pedantic } = Lexer.rules.block;
  let seed = 7488;
  const next = (below: number): number => {
    seed = (seed * 48271) % 2147483647;
    return seed % below;
  };
  for (const block of [gfm, normal, pedantic]) {
    const own = withSigns({ ...new Lexer().options.tokenizer!.rules, block }).block.blockquote;
    for (let count = 0; count < 2000; count++) {
      const lines = Array.from({ length: next(7) }, () => LINES[next(LINES.length)]);
      const text = [QUOTED[next(QUOTED.length)], ...lines].join(next(4) ? "\n" : "\r\n") + (next(2) ? "\n" : "");
      expect(own.exec(text)?.[0], JSON.stringify(text)).toBe(block.blockquote.exec(text)?.[0]);
    }
    expect(own.exec("a\n> b")).toBeNull();
  }
});

test("our own rule for a quote is in use with our version of marked", () => {
  const { gfm, normal, pedantic } = Lexer.rules.block;
  const { rules } = new Lexer().options.tokenizer!;
  for (const block of [gfm, normal, pedantic]) {
    expect(withSigns({ ...rules, block }).block.blockquote).not.toBe(block.blockquote);
  }
});

test("a renderer with another version of marked keeps the rule of that version", () => {
  const others = {
    "marked 18.1.3":
      /^( {0,3}> ?(?:(?![ \t]*(?:\n|$))(([^\n]+(?:\n(?! {0,3}((?:-[\t ]*){3,}|(?:_[ \t]*){3,}|(?:\*[ \t]*){3,})(?:\n+|$)| {0,3}#{1,6}(?:\s|$)| {0,3}>| {0,3}(?:`{3,}(?=[^`\n]*(?:\n|$))|~~~)[^\n]*(?:\n|$)| {0,3}(?:[*+-]|\d{1,9}[.)])(?:[ \t]|\n|$)| {0,3}(?:<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|meta|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?: +|\n|\/?>)|<(?:(?:script|pre|style|textarea)(?:[\s>]|$)|!--)|<\?|<![A-Za-z]|<!\[CDATA\[)|[ \t]+\n)[^\n]+)*))|[^\n]*)(?:\n|$))+/,
    "another form": /^(?: {0,3}>[^\n]*(?:\n|$))+/,
    "a third part": /^( {0,3}> ?[^\n]*(?:\n|$))(?: {0,3}> ?[^\n]*(?:\n|$))?(?: {0,3}> ?[^\n]*(?:\n|$))*/,
    "another end": /^( {0,3}> ?[^\n]*(?:\n|$))(?: {0,3}> ?[^\n]*(?:\n|$))+|^ {0,3}>[^\n]*(?:\n|$)/,
  };
  for (const [name, blockquote] of Object.entries(others)) {
    const ofVersion = (tokenizer: Tokenizer): Tokenizer =>
      new Proxy(tokenizer, {
        set: (target, key, value) =>
          Reflect.set(target, key, key === "rules" ? { ...value, block: { ...value.block, blockquote } } : value, target),
      });
    const readers = [
      new Marked({ gfm: true }).setOptions({ tokenizer: ofVersion(new Tokenizer()) }).use(markdownInfoBlocks({ locale: "en" })),
      new Marked({ gfm: true }).setOptions({ tokenizer: ofVersion(markdownTokenizer()) }),
    ];
    for (const reader of readers) {
      expect(reader.parse("word"), name).toBe("<p>word</p>\n");
      expect(reader.parse("> a\n> b\n\nword"), name).toBe("<blockquote>\n<p>a\nb</p>\n</blockquote>\n<p>word</p>\n");
      expect(reader.defaults.tokenizer!.rules.block.blockquote, name).toBe(blockquote);
    }
  }
});

test("a renderer with another version of marked reads a text, a list and a quote", () => {
  const { rules } = new Lexer({ gfm: true }).options.tokenizer!;
  const names = (value: Tokenizer["rules"]) => [value, value.block, value.inline, value.other].map((part) => Object.keys(part).sort());
  const own = withSigns(rules);
  expect(names(own)).toEqual(names(rules));
  const { textIndentedContinuation, tableHeader, tableContent, listSetextUnderline, tableDelimiterRow, ...other } = rules.other;
  const { lheadingAfterDef, ...block } = rules.block;
  const older = { ...rules, block, other } as Tokenizer["rules"];
  const added = withSigns(older);
  expect(names(added)).toEqual(names(rules));
  for (const part of ["block", "inline", "other"] as const) {
    const theirs: Record<string, unknown> = older[part];
    const changed = Object.entries(added[part]).filter(([name, rule]) => name in theirs && theirs[name] !== rule);
    const expected = { block: ["blockquote", "hr"], inline: [], other: ["hrRegex", "nestedBlockMarker", "nestedContainerMarkers"] };
    expect(changed.map(([name]) => name).sort()).toEqual(expected[part]);
  }
  const ofVersion = (tokenizer: Tokenizer): Tokenizer =>
    new Proxy(tokenizer, {
      set: (target, key, value) => Reflect.set(target, key, key === "rules" && value.block === rules.block ? older : value, target),
    });
  const readers = [
    new Marked({ gfm: true }).setOptions({ tokenizer: ofVersion(new Tokenizer()) }).use(markdownInfoBlocks({ locale: "en" })),
    new Marked({ gfm: true }).setOptions({ tokenizer: ofVersion(markdownTokenizer()) }),
  ];
  for (const reader of readers) {
    expect(reader.parse("a\nb\n\n- c\n- d\n\n> e\n> f")).toBe(
      "<p>a\nb</p>\n<ul>\n<li>c</li>\n<li>d</li>\n</ul>\n<blockquote>\n<p>e\nf</p>\n</blockquote>\n",
    );
    expect(() => reader.parse("> - a\n--")).not.toThrow();
  }
});

test("a horizontal rule in a quote ends its list item, and the next line is below the list", () => {
  const own = new Marked({ gfm: true }).setOptions({ tokenizer: markdownTokenizer() });
  expect(own.parse("- > - --\nText")).toBe("<ul>\n<li><blockquote>\n<hr>\n</blockquote>\n</li>\n</ul>\n<p>Text</p>\n");
});

const nested = (...items: string[]): string => items.reduceRight((below, item) => `<ul>\n<li>${item}${below}</li>\n</ul>\n`, "");
const quoted = (html: string): string => `<blockquote>\n${html}</blockquote>\n`;
const BOX = '<input disabled="" type="checkbox"> ';
const LIST = "<ul>\n<li>one</li>\n<li>two</li>\n</ul>\n";
test.each([
  ["> \t- one\n> \t- two", `<blockquote>\n${LIST}</blockquote>\n`],
  ["> Words:\n> \t- one\n> \t- two", `<blockquote>\n<p>Words:</p>\n${LIST}</blockquote>\n`],
  ["> Words:\n>\n> \t1. one\n> \t2. two", "<blockquote>\n<p>Words:</p>\n<ol>\n<li>one</li>\n<li>two</li>\n</ol>\n</blockquote>\n"],
  [">> \t- one\n>> \t- two", `<blockquote>\n<blockquote>\n${LIST}</blockquote>\n</blockquote>\n`],
  ["> - one\n> \t- two\n> \t\t- three", quoted(nested("one", "two", "three"))],
  ["> - [ ] one\n> \t- [ ] two\n> \t\t- [ ] three", quoted(nested(`${BOX}one`, `${BOX}two`, `${BOX}three`))],
  ["> \t- one\n> \t\t- two", quoted(nested("one", "two"))],
  ["> \t- [ ] one\n> \t\t- [ ] two", quoted(nested(`${BOX}one`, `${BOX}two`))],
  ["> -\tone\n> \t- two", quoted(nested("one", "two"))],
  ["> \t- ```\n> \t  x\n> \t  ```", quoted(nested("<pre><code>x\n</code></pre>\n"))],
  ["> > \t- one", "<blockquote>\n<blockquote>\n<pre><code>- one\n</code></pre>\n</blockquote>\n</blockquote>\n"],
  ["> ```\n> \t- one\n> ```", "<blockquote>\n<pre><code>\t- one\n</code></pre>\n</blockquote>\n"],
])("a tab among the signs of a quote goes on to the next tab stop of its line: %j", (text, html) => {
  const own = new Marked({ gfm: true }).setOptions({ tokenizer: markdownTokenizer() });
  expect(own.parse(text)).toBe(html);
  expect(own.lexer(`${text}\n\nText`).map(({ raw }) => raw)).toEqual([text, "\n\n", "Text"]);
  const boxes = new Marked(markdownInfoBlocks());
  expect(boxes.parse(text)).toBe(html);
  expect(boxes.parse(`> [!note]\n${text}`)).toContain(html.slice("<blockquote>\n".length, -"</blockquote>\n".length));
});
