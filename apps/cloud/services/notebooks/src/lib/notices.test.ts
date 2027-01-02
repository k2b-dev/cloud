import { expect, test } from "bun:test";
import { buildMarkdownPdfHtml } from "@k2b/cloud/services/pdf";
import { markdown } from "@k2b/cloud/shared";
import { renderSafeMarkdown } from "@k2b/ui";
import { earlyViewOf } from "../frontend/[id]/_components/editor/early-view.fixture";
import { earlyViewHtml } from "../frontend/[id]/_components/editor/note-preview";
import { renderNotebookBook } from "./book-renderer";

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

const OPENERS = [
  "> [!recipe] Pancakes",
  "> [!NOTE]",
  ">[!tip] No space",
  ">\t[!important]\tTab",
  "   > [!caution|50] Width",
  "> [!warning]- Folded",
  `> [!${"é".repeat(60)}]`,
  `> [!${"a".repeat(61)}] Too long`,
  "> [!🍰] Cake",
  "> [! ] Blank",
  "> [!recipe](https://example.test)",
  "> [!recipe]: https://example.test",
  "> [![Photo](https://example.test/a.png)](https://example.test)",
  "> [!danger] <b title='x'>Title</b> \"quoted\"",
  "    > [!recipe] Code",
  "> > [!recipe] Nested",
  "- > [!recipe] In a list",
  "> Quote",
  // Always closed: Book and the editor keep everything below an open one as source, the other views only its first line.
  ":::info Old form\nText\n:::",
];
const LINES = [
  "> Text with **bold** words",
  ">",
  "> - item",
  "> > quoted",
  "> [!tip] Second",
  "> ```",
  "> ## Heading",
  "lazy line",
  ">\u00a0",
  "\u3000",
  "",
  "",
  "- item",
  "1. one",
  "# Heading",
  "```",
  "---",
  "| a | b |",
];

/** A note of quotes, lists, fences and half-written lines around the first line of a notice. */
const generated = (seed: number): string => {
  const next = dice(seed);
  const pick = (all: readonly string[]) => all[Math.floor(next() * all.length)]!;
  const lines = Array.from({ length: 3 + Math.floor(next() * 8) }, () => pick(next() < 0.35 ? OPENERS : LINES));
  return `Start\n\n${lines.join(next() < 0.2 ? "\r\n" : "\n")}\n\nEnd`;
};

/** The notices of a page: color and visible heading of each. */
const noticesOf = (html: string) =>
  Array.from(
    html.matchAll(/<aside class="k2b-notice-card k2b-callout" data-tone="(\w+)"[^>]*><svg.*?<\/svg>(?:<p[^>]*>(.*?)<\/p>)?/g),
    ([, tone, title]) => [tone, title?.replaceAll("&quot;", '"').replaceAll("&#39;", "'")].join(": "),
  );

test.each([
  ["a sentence below it", "> [!recipe] Pancakes\n> Mix flour and milk.\n>\u00a0\nLet the dough rest.", ["neutral: Pancakes"]],
  ["a notice further down", "> Quoted words\n>\u00a0\nlazy words\n> [!warning] Hot\n> The pan is hot.", []],
])("a quote goes on after a line with a no-break space in every view: %s", (_name, note, expected) => {
  const views = [
    renderNotebookBook({ markdown: note, notebookId: "book01", locale: "en" }).html,
    renderSafeMarkdown(note),
    markdown.renderSync(note),
    buildMarkdownPdfHtml({ markdown: note }),
    earlyViewHtml(earlyViewOf(note), undefined),
  ];
  for (const html of views) expect(noticesOf(html)).toEqual(expected);
  // The sentence belongs to the notice, so nothing follows it.
  if (expected.length) for (const html of views) expect(html.slice(0, html.indexOf("</aside>"))).toContain("Let the dough rest.");
});

test("the editor, Book, every other Markdown view and the PDF draw the same notices", () => {
  let drawn = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const note = generated(seed);
    // The editor holds a note with one kind of line end.
    const text = note.replaceAll("\r\n", "\n");
    const book = noticesOf(renderNotebookBook({ markdown: note, notebookId: "book01", locale: "en" }).html);
    drawn += book.length;
    expect(noticesOf(markdown.renderSync(note)), `Markdown, seed ${seed}: ${JSON.stringify(note)}`).toEqual(book);
    expect(noticesOf(buildMarkdownPdfHtml({ markdown: note })), `PDF, seed ${seed}: ${JSON.stringify(note)}`).toEqual(book);
    expect(noticesOf(earlyViewHtml(earlyViewOf(text), undefined)), `editor, seed ${seed}: ${JSON.stringify(note)}`).toEqual(book);
  }
  expect(drawn).toBeGreaterThan(150);
});

/**
 * What a person reads of the note, without the signs of quotes and code: the editor shows those inside a notice as they are
 * written. The line above a table in the editor is not part of the note.
 */
const words = (html: string) =>
  html
    .replace(/<style[\s\S]*?<\/style>|<div class="k2b-ste-line"[\s\S]*?<\/div>/g, "")
    .replace(/<[^>]*>|&gt;|```/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Everything that draws a whole note. */
const NOTE_VIEWS: Record<string, (text: string) => string> = {
  editor: (text) => earlyViewHtml(earlyViewOf(text), undefined),
  Book: (text) => renderNotebookBook({ markdown: text, notebookId: "book01", locale: "en" }).html,
  Markdown: (text) => markdown.renderSync(text),
  MarkdownView: (text) => renderSafeMarkdown(text),
  PDF: (text) => buildMarkdownPdfHtml({ markdown: text }),
};

test("a quote inside a notice or a quote shows every word once when a line without a sign goes on with it", () => {
  let texts = 0;
  for (const opener of ["> [!note] Call", "> Call\n>"])
    for (const depth of [2, 3, 4])
      for (const signed of [2, 3, 4])
        for (const [unsigned, deeper] of [
          [1, 0],
          [2, 0],
          [1, 1],
        ] as const) {
          const said = Array.from({ length: signed + unsigned }, (_, index) => `word${index} of a line`);
          const lines = said.map((line, index) => `${index < signed ? "> ".repeat(index ? depth + deeper : depth) : ""}${line}`);
          const text = [opener, ...lines, "", "End"].join("\n");
          for (const [view, render] of Object.entries(NOTE_VIEWS)) {
            const shown = words(render(text));
            expect(shown.slice(shown.indexOf("Call")), `${view}: ${text}`).toStartWith(`Call ${said.join(" ")} End`);
          }
          texts++;
        }
  expect(texts).toBe(54);
});

test.each([
  ["an empty line", ["", "Below"], "Below"],
  ["a list", ["- item", "- second"], "item second"],
  ["a table", ["", "| A | B |", "| --- | --- |", "| 1 | 2 |"], "A B 1 2"],
  ["a code block", ["```", "code", "```"], "code"],
  ["a line of equals signs", ["==="], "==="],
  ["a line of dashes", ["---", "Below"], "Below"],
])("a quote inside a notice shows every word once above %s", (_name, below, said) => {
  for (const depth of [2, 3]) {
    const sign = "> ".repeat(depth);
    const text = ["> [!note] Call", `${sign}First words`, `${sign}second line`, "last line", ...below].join("\n");
    for (const [view, render] of Object.entries(NOTE_VIEWS)) {
      const shown = words(render(text));
      expect(shown.slice(shown.indexOf("Call")), `${view}: ${text}`).toStartWith(`Call First words second line last line ${said}`);
    }
  }
});
