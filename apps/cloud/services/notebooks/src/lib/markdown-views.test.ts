import { expect, test } from "bun:test";
import { buildMarkdownPdfHtml } from "@k2b/cloud/services/pdf";
import { markdown } from "@k2b/cloud/shared";
import { renderSafeMarkdown } from "@k2b/ui";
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
