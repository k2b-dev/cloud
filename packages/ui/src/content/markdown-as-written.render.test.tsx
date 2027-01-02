import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { Lexer, Parser } from "marked";
import { type Component, createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-markdown-as-written-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { LocaleProvider, MarkdownEditor, MarkdownView, MessageRow, renderSafeMarkdown } = await import("../index");
const { Prose } = await import("../v2/content");

const fail = () => {
  throw new Error("Not readable");
};
let standIn: { mockRestore: () => void } | undefined;
/** The reader fails for every text until the test ends. */
const unreadable = () => {
  standIn = spyOn(Lexer.prototype, "blockTokens").mockImplementation(fail);
};
afterEach(() => {
  standIn?.mockRestore();
  standIn = undefined;
});

const draw = <Props extends object>(component: Component<Props>, props: Props) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "en",
      get children() {
        return createComponent(component, props);
      },
    }),
  );

const source = [
  "# Title & more",
  "",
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
  "",
  "&lt;script&gt;alert(1)&lt;/script&gt;",
  "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;",
  "[link](javascript:alert(1)) &lt;b title=&#39;x",
  "```",
  "&lt;/code&gt;&lt;/pre&gt;&lt;/p&gt;&lt;/div&gt;",
  "```",
  "&amp;lt;i&amp;gt;",
].join("<br>");

describe("a text that cannot be read as Markdown", () => {
  test("shows as it was written, with its lines, and HTML in it has no effect", () => {
    unreadable();
    expect(renderSafeMarkdown(source)).toBe(`<p>${written}</p>\n`);
    expect(renderSafeMarkdown("one\r\ntwo\rthree\n")).toBe("<p>one<br>two<br>three<br></p>\n");
  });

  test("shows as it was written when only drawing it fails", () => {
    standIn = spyOn(Parser.prototype, "parse").mockImplementation(fail);
    expect(renderSafeMarkdown(source)).toBe(`<p>${written}</p>\n`);
  });

  test("shows in MarkdownView, in Prose and in the preview of the Markdown field", () => {
    unreadable();
    expect(draw(MarkdownView, { markdown: source })).toContain(`<p>${written}</p>`);
    expect(draw(Prose, { markdown: source })).toContain(`<p>${written}</p>`);
    expect(draw(MarkdownEditor, { value: source, "aria-label": "Text", variant: "subtle" })).toContain(`<p>${written}</p>`);
  });

  const row = (text: string, edited = false) => draw(MessageRow, { author: { name: "Nora Brandt" }, text, time: "09:31", edited });

  test("shows in a message, and the mark of an edited message ends its last line", () => {
    unreadable();
    expect(row(source)).toContain(`><p>${written}</p>\n</div>`);
    expect(row(source)).not.toContain("k2b-message-row__copy");
    expect(row("one\ntwo", true)).toContain('<p>one<br>two <span class="k2b-message-row__edited">edited</span></p>');
  });

  test("folds a long message, whose empty lines count, and moves the mark of an edited message below it", () => {
    unreadable();
    const lines = (count: number) => Array.from({ length: count }, () => "Line").join("\n");
    expect(row(lines(14))).not.toContain("data-collapsed");
    expect(row(`Line${"\n".repeat(13)}Line`)).not.toContain("data-collapsed");
    expect(row("word ".repeat(300))).toContain("data-collapsed");
    for (const long of [lines(15), `Line${"\n".repeat(14)}Line`]) {
      const html = row(long, true);
      expect(html).toContain("data-collapsed");
      expect(html).toContain("Show more");
      expect(html.match(/k2b-message-row__edited/g)).toHaveLength(1);
      expect(html.indexOf("k2b-message-row__edited")).toBeGreaterThan(html.indexOf("Show more"));
    }
  });
});
