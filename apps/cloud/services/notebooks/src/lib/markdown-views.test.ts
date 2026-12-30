import { expect, test } from "bun:test";
import { syntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { buildMarkdownPdfHtml } from "@k2b/cloud/services/pdf";
import { markdown } from "@k2b/cloud/shared";
import { markdownExtension } from "@k2b/editor/markdown";
import { textPieces } from "@k2b/editor/markdown/static";
import { renderSafeMarkdown } from "@k2b/ui";
import { findTables } from "@k2b/ui/text-editor/model";
import { earlyViewOf } from "../frontend/[id]/_components/editor/early-view.fixture";
import { earlyViewHtml } from "../frontend/[id]/_components/editor/note-preview";
import { renderNotebookBook } from "./book-renderer";

/** Everything that draws a whole Markdown text for reading. */
const VIEWS: Record<string, (text: string) => string> = {
  Book: (text) => renderNotebookBook({ markdown: text, notebookId: "book01", locale: "en" }).html,
  MarkdownView: (text) => renderSafeMarkdown(text),
  Markdown: (text) => markdown.renderSync(text),
  PDF: (text) => buildMarkdownPdfHtml({ markdown: text }),
};

test.each([
  ["_info@example.org", "mailto:_info@example.org"],
  ["_a_b@example.org", "mailto:_a_b@example.org"],
  ["www.example.org@", "http://www.example.org@"],
])("%s is a link to exactly this address in every view", (address, href) => {
  for (const text of [address, `Write to ${address} today.`, `- ${address}\n- Second item`, `| Address |\n| --- |\n| ${address} |`])
    for (const [view, render] of Object.entries(VIEWS))
      expect(
        Array.from(render(text).matchAll(/<a\b[^>]*? href="([^"]*)"/g), ([, target]) => target),
        `${view}: ${text}`,
      ).toEqual([href]);
});

const ROWS = ["| Item | Count |", "| --- | --- |", "| Ink | 3 |", "| Paper | 4 |"];
/** Everything that looks for the tables that a person can edit. It finds those outside of lists and quotes. */
const EDITORS: Record<string, (text: string) => boolean> = {
  "note editor": (text) =>
    syntaxTree(EditorState.create({ doc: text, extensions: markdownExtension() })).topNode.getChild("Table") !== null,
  "first view": (text) => earlyViewHtml(earlyViewOf(text), undefined).includes("<table"),
  commands: (text) => findTables(text).length > 0,
  // Of a table, a hit in one row is shown without the other rows.
  search: (text) => !textPieces(text)(text.indexOf("Paper"))?.text.includes("Ink"),
};
const table = (first: string, before = "") => [first, ...ROWS.map((row) => before + row)].join("\n");

test.each([
  ["Text", true],
  ["- Item", false],
  ["1. Item", false],
  ["- Item\n  - Part", false],
  ["> Quote", false],
  ["> [!note] Box", false],
  ["> Quote\n> - Item", false],
  ["> [!note] Box\n> - Item", false],
  ["> Quote\n> :::", false],
  [":::note Box\nText\n:::", true],
  ["- Item\n:::", false],
  ["- Item\n:::\nText", false],
  [":::note Box\nText\n:::\n\n- Item\n:::", false],
  [":::note Box\n- Item\n:::", true],
  [":::note Box\n> Quote\n:::", true],
  [":::note Box\n\nText\n\n1. Item\n   - Part\n:::", true],
  [":::note Box\n- Item\n:::\nText", true],
  [":::note Box\n> Quote\n:::\nText\nmore", true],
  ["Text\n  :::Warning\n- Item\n:::\n@prices", true],
  [":::note Box\n- Item\n:::\n- Item", false],
])("a table right below %j is the same for readers and editors", (first, isTable) => {
  for (const [text, expected] of [
    [table(first), isTable],
    [table(`${first}\n`), true],
  ] as const) {
    for (const [view, render] of Object.entries(VIEWS)) expect(render(text).includes("<table"), `${view}: ${text}`).toBe(expected);
    for (const [view, finds] of Object.entries(EDITORS)) expect(finds(text), `${view}: ${text}`).toBe(expected);
  }
});

test("a `:::` that is indented further than the box does not end it, and a table right below is text everywhere", () => {
  const text = `${table(":::note Box\n1. Item\n  :::")}\n:::`;
  for (const [view, render] of Object.entries(VIEWS)) expect(render(text).includes("<table"), view).toBe(false);
  for (const [view, finds] of Object.entries(EDITORS)) expect(finds(text), view).toBe(false);
});

test.each([
  ["- Item", "  "],
  ["1. Item", "   "],
  ["> Quote", "> "],
  ["> [!note] Box", "> "],
  ["> Quote\n> - Item", ">   "],
  ["> [!note] Box\n> - Item", ">   "],
])("a table inside %j is a table for readers and text in the editor", (first, before) => {
  const text = table(first, before);
  for (const [view, render] of Object.entries(VIEWS)) expect(render(text).includes("<table"), `${view}: ${text}`).toBe(true);
  for (const [view, finds] of Object.entries(EDITORS)) expect(finds(text), `${view}: ${text}`).toBe(false);
});

test.each(["> Quote\n> - Item", "> [!note] Box\n> - Item"])(
  "a table in the quote, right below the item of %j, is text everywhere",
  (first) => {
    const text = table(first, "> ");
    for (const [view, render] of Object.entries(VIEWS)) expect(render(text).includes("<table"), `${view}: ${text}`).toBe(false);
    for (const [view, finds] of Object.entries(EDITORS)) expect(finds(text), `${view}: ${text}`).toBe(false);
  },
);
