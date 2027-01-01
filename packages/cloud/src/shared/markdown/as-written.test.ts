import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Lexer } from "marked";
import { renderMarkdown, renderMarkdownSync, renderReadableMarkdown } from ".";

let reader: { mockRestore: () => void };
beforeEach(() => {
  reader = spyOn(Lexer.prototype, "blockTokens").mockImplementation(() => {
    throw new Error("Not readable");
  });
});
afterEach(() => reader.mockRestore());

const source = [
  "# Title & more",
  "",
  "<script>alert(1)</script>",
  '<img src=x onerror="alert(1)">',
  "[link](javascript:alert(1)) <b title='x",
  "```",
  "</code></pre></p></div>",
  "```",
  "&lt;i&gt;",
].join("\n");
const written = [
  "# Title &amp; more",
  "",
  "&lt;script&gt;alert(1)&lt;/script&gt;",
  "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;",
  "[link](javascript:alert(1)) &lt;b title=&#39;x",
  "```",
  "&lt;/code&gt;&lt;/pre&gt;&lt;/p&gt;&lt;/div&gt;",
  "```",
  "&amp;lt;i&amp;gt;",
].join("<br />");

describe("a text that cannot be read as Markdown", () => {
  test("shows as it was written, with its lines, and HTML in it has no effect", () => {
    for (const render of [renderMarkdown, renderMarkdownSync]) {
      expect(render(source)).toBe(`<p>${written}</p>\n`);
      expect(render(source, { links: "plain", locale: "de" })).toBe(`<p>${written}</p>\n`);
      expect(render("one\r\ntwo\rthree")).toBe("<p>one<br />two<br />three</p>\n");
    }
  });

  test("throws in what is sent", () => {
    for (const render of [renderMarkdown, renderMarkdownSync])
      expect(() => render(source, { links: "plain", output: "email" })).toThrow("Not readable");
    expect(() => renderReadableMarkdown(source)).toThrow("Not readable");
  });
});
