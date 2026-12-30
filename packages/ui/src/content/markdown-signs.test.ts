import { expect, test } from "bun:test";
import { Marked } from "marked";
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
