import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-markdown-info-blocks-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Lexer, Marked } = await import("marked");
const { LocaleProvider } = await import("../intl/locale");
const { default: MarkdownView, renderSafeMarkdown } = await import("./MarkdownView");
const { findMarkdownInfoBlocks, MARKDOWN_CALLOUT_CLASSES, markdownInfoBlocks, renderMarkdownInfoBlock, scanMarkdownInfoBlock } =
  await import("./markdown-info-blocks");

const view = (markdown: string, locale?: string) =>
  renderToString(() =>
    locale
      ? createComponent(LocaleProvider, {
          locale,
          get children() {
            return createComponent(MarkdownView, { markdown });
          },
        })
      : createComponent(MarkdownView, { markdown }),
  );

const types = [
  ["note", "neutral", "Note", "Notiz"],
  ["info", "info", "Info", "Info"],
  ["success", "success", "Success", "Erfolg"],
  ["warning", "warning", "Warning", "Warnung"],
  ["danger", "danger", "Danger", "Gefahr"],
] as const;

describe("MarkdownView info blocks", () => {
  test("each type has its own decorative icon, tone, and localized screen-reader name", () => {
    const icons = new Set<string>();
    for (const [type, tone, en, de] of types) {
      const source = `:::${type}\nBack up **first**.\n:::`;
      for (const [locale, label] of [
        ["en", en],
        ["de", de],
      ] as const) {
        const block = renderMarkdownInfoBlock({ type, bodyHtml: "<p>Back up <strong>first</strong>.</p>\n", locale });
        expect(renderSafeMarkdown(source, { locale })).toBe(block);
        expect(view(source, locale)).toContain(block);
        expect(block).toStartWith(`<aside class="k2b-notice-card ${MARKDOWN_CALLOUT_CLASSES.root}" data-tone="${tone}" role="note">`);
        expect(block.match(/<svg\b/g)).toHaveLength(1);
        expect(block).toContain(`<svg class="${MARKDOWN_CALLOUT_CLASSES.icon}" aria-hidden="true"`);
        expect(block).toContain(`<span class="k2b-sr-only">${label}: </span>`);
        icons.add(block.match(/<svg[^>]*>(.*?)<\/svg>/)?.[1] ?? "");
        const titled = renderMarkdownInfoBlock({
          type,
          title: "Before deleting",
          bodyHtml: "<p>Back up <strong>first</strong>.</p>\n",
          locale,
        });
        const titledSource = `:::${type} Before deleting\nBack up **first**.\n:::`;
        expect(titled).not.toContain("k2b-sr-only");
        expect(renderSafeMarkdown(titledSource, { locale })).toBe(titled);
        expect(view(titledSource, locale)).toContain(titled);
      }
    }
    expect(icons.size).toBe(5);
  });

  test("a title is the visible heading and replaces the screen-reader name", () => {
    const html = view(":::warning Before <deleting>\nThis cannot be undone.\n:::", "de");

    expect(html).toContain('<p class="k2b-notice-card__title">Before &lt;deleting&gt;</p>');
    expect(html).not.toContain("k2b-sr-only");
    expect(html).not.toContain(":::");
  });

  test("the body is safe Markdown with the same escaping as the rest of the view", () => {
    const html = renderSafeMarkdown(
      ":::danger\n<img src=x onerror=alert(1)> [run](javascript:alert(1)) [docs](https://example.com)\n\n- one\n- two\n:::",
      { linkTarget: "_blank" },
    );

    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("javascript:");
    expect(html).toContain(
      '<a href="https://example.com" class="k2b-text-link" data-link="web" aria-label="docs (example.com)" target="_blank" rel="noopener noreferrer">docs<span class="k2b-text-link__host" aria-hidden="true">example.com</span><i class="k2b-text-link__external ti ti-arrow-up-right" aria-hidden="true"></i></a>',
    );
    expect(html).toContain("<li>one</li>");
  });

  test("blocks start a new block after a paragraph and end at their own closing line", () => {
    const html = renderSafeMarkdown("Intro\n:::note\n```\n:::\n```\n:::\nOutro");

    expect(html).toBe(
      `<p>Intro</p>\n${renderMarkdownInfoBlock({ type: "note", bodyHtml: "<pre><code>:::\n</code></pre>\n" })}<p>Outro</p>\n`,
    );
  });

  test("unclosed, unknown, nested, and indented-code blocks stay ordinary text", () => {
    for (const source of [
      ":::note\nNever closed",
      ":::notes\nUnknown\n:::",
      "- item\n  :::note\n  Inside a list\n  :::",
      "> :::note\n> Inside a quote\n> :::",
      "    :::note\n    Code\n    :::",
    ]) {
      expect(renderSafeMarkdown(source), source).not.toContain("<aside");
    }
    // A block inside a block is the outer body's text; the first closing line ends the outer block.
    const nested = renderSafeMarkdown(":::note\n:::info\nInner\n:::\n:::");
    expect(nested.match(/<aside /g)?.length).toBe(1);
    expect(nested).toContain("<p>:::info\nInner</p>");
  });

  test("the scanner reports the exact extent applications reuse", () => {
    expect(scanMarkdownInfoBlock("Text")).toBeNull();
    expect(scanMarkdownInfoBlock("  :::info  Title  \nBody\n  :::\nAfter")).toEqual({
      type: "info",
      title: "Title",
      body: "Body",
      length: "  :::info  Title  \nBody\n  :::\n".length,
      closed: true,
    });
    // A closing line indented deeper than the opener belongs to the body.
    expect(scanMarkdownInfoBlock(":::note\nBody\n  :::")).toMatchObject({ closed: false, length: ":::note\nBody\n  :::".length });
  });

  test("the type takes any letter case and renders lowercase", () => {
    expect(renderSafeMarkdown(":::WARNING\nBody\n:::")).toBe(renderMarkdownInfoBlock({ type: "warning", bodyHtml: "<p>Body</p>\n" }));
    expect(scanMarkdownInfoBlock(":::Note Title\nBody\n:::")).toMatchObject({ type: "note", title: "Title", closed: true });
  });

  test("a line of inline HTML continues the body's paragraph and cannot hide the closing line", () => {
    expect(renderSafeMarkdown(":::note\nLine one\n<br>\n:::\n\nafter")).toBe(
      `${renderMarkdownInfoBlock({ type: "note", bodyHtml: "<p>Line one\n&lt;br&gt;</p>\n" })}<p>after</p>\n`,
    );
    // Block HTML still keeps its lines, as it would anywhere else.
    expect(scanMarkdownInfoBlock(":::note\n<div>\n:::\n</div>\n\n:::")).toMatchObject({ body: "<div>\n:::\n</div>\n", closed: true });
  });

  test("code in a list item cannot close an indented block, but a line that leaves the item can", () => {
    expect(scanMarkdownInfoBlock("  :::note\n- item\n\n  ```\n  :::\n  ```\n  :::\nafter")).toMatchObject({
      body: "- item\n\n  ```\n  :::\n  ```",
      closed: true,
    });
    expect(scanMarkdownInfoBlock(":::note\n- item\n  ```\n  code\n:::\nafter")).toMatchObject({
      body: "- item\n  ```\n  code",
      closed: true,
    });
  });

  test("the scanner accepts any line endings and counts the source as given", () => {
    const source = ":::note\r\n~~~\r\n:::\r\n~~~\r\n:::\r\nAfter";
    const block = scanMarkdownInfoBlock(source);

    expect(block).toMatchObject({ body: "~~~\n:::\n~~~", closed: true });
    expect(source.slice(block?.length)).toBe("After");
  });

  test("a document without a closed block renders as if blocks did not exist", () => {
    const plain = new Marked();
    const blocks = new Marked(markdownInfoBlocks());
    for (const source of [
      ":::note\ntext\n".repeat(20),
      "  :::note\n- a\n".repeat(5),
      "> quote\n   :::\n===\n:::info\n<br>\n| - | - |\n===\n:::",
      "Title\n:::note\n---",
    ]) {
      expect(blocks.parse(source), source).toBe(plain.parse(source) as string);
    }
  });

  test("paragraphs end only at blocks that close, and a setext underline cannot swallow one", () => {
    const [extension] = markdownInfoBlocks().extensions ?? [];
    if (!extension || !("start" in extension) || !extension.start) throw new Error("the extension has a start function");
    const start = extension.start;
    let splits = 0;
    const counting = new Marked({
      ...markdownInfoBlocks(),
      extensions: [
        {
          ...extension,
          start(source) {
            const index = start.call(this, source);
            if (typeof index === "number") splits++;
            return index;
          },
        },
      ],
    });

    counting.parse(":::note\ntext\n".repeat(50));
    expect(splits).toBe(0);
    const html = counting.parse("x\n:::note\nb\n:::\n".repeat(50)) as string;
    expect(splits).toBe(50);
    expect(html.match(/<aside /g)?.length).toBe(50);
    expect(renderSafeMarkdown("Intro\n:::note\nBody\n:::\n---")).toBe(
      `<p>Intro</p>\n${renderMarkdownInfoBlock({ type: "note", bodyHtml: "<p>Body</p>\n" })}<hr>\n`,
    );
  });

  test("documents with many openers render in linear time", () => {
    // Each of these took tens of seconds while every opener rescanned the rest of the document.
    for (const source of [":::note\ntext\n".repeat(1600), "x\n:::note\nb\n:::\n".repeat(1500), "  :::note\n- a\n".repeat(1600)]) {
      const started = performance.now();
      renderSafeMarkdown(source);
      expect(performance.now() - started).toBeLessThan(2_000);
    }
  });

  test("scanning keeps no state between documents", () => {
    // The tokenizer's lexer queues inline work for every list item; a shared one would grow forever.
    const inline = Lexer.prototype.inline;
    const lexers = new Set<InstanceType<typeof Lexer>>();
    Lexer.prototype.inline = function (this: InstanceType<typeof Lexer>, ...args: Parameters<typeof inline>) {
      lexers.add(this);
      return inline.apply(this, args);
    };
    try {
      for (let index = 0; index < 100; index++) scanMarkdownInfoBlock(":::note\n- a list item\n> a quote\n:::");
    } finally {
      Lexer.prototype.inline = inline;
    }
    expect(lexers.size).toBe(100);
    expect(Math.max(...[...lexers].map((lexer) => lexer.inlineQueue.length))).toBeLessThanOrEqual(2);
  });

  test("locales that share a UI catalog share one extension", () => {
    expect(markdownInfoBlocks({ locale: "de-x-private" })).toBe(markdownInfoBlocks({ locale: "de" }));
    expect(markdownInfoBlocks({ locale: "en-x-000001" })).toBe(markdownInfoBlocks({ locale: "en" }));
    expect(markdownInfoBlocks({ locale: "de" })).not.toBe(markdownInfoBlocks({ locale: "en" }));
  });
});

/** What stands in the icon's place, the tone, and the visible heading of the only block. */
const look = (html: string) => ({
  icon: html.match(/<svg[^>]*>(.*?)<\/svg>/)?.[1],
  tone: html.match(/<aside [^>]*data-tone="([^"]*)"/)?.[1],
  title: html.match(/<p class="k2b-notice-card__title">(.*?)<\/p>/)?.[1],
});

describe("Info blocks in the form of a quote", () => {
  test("the five types look exactly as in the older form, in any letter case", () => {
    for (const [type] of types)
      for (const locale of ["en", "de"])
        for (const word of [type, type.toUpperCase(), `${type}|50`])
          for (const title of ["", " Before <deleting>"]) {
            const old = `:::${type}${title}\nBack up **first**.\n\n- one\n:::`;
            expect(renderSafeMarkdown(`> [!${word}]${title}\n> Back up **first**.\n>\n> - one`, { locale })).toBe(
              renderSafeMarkdown(old, { locale }),
            );
          }
  });

  test("tip, important, and caution have their own look; every other word is gray with a bookmark", () => {
    const seen = (word: string, locale = "en") => look(renderSafeMarkdown(`> [!${word}]\n> Body`, { locale }));
    expect(seen("TIP")).toMatchObject({ tone: "success", title: "Tip" });
    expect(seen("Important")).toMatchObject({ tone: "important", title: "Important" });
    expect(seen("caution")).toMatchObject({ tone: "danger", title: "Caution" });
    expect(["tip", "important", "caution"].map((word) => seen(word, "de").title)).toEqual(["Tipp", "Wichtig", "Vorsicht"]);
    const recipe = seen("recipe");
    expect(recipe).toMatchObject({ tone: "neutral", title: "Recipe" });
    expect(recipe.icon).toContain("M18 7v14l-6 -4l-6 4v-14");
    for (const [word, title] of [
      ["constructor", "Constructor"],
      ["straße im Ort", "Straße im Ort"],
      ["übung_2-b", "Übung_2-b"],
      ["7 days", "7 days"],
      ["नमस्ते", "नमस्ते"],
      ["料理", "料理"],
    ] as const)
      expect(seen(word), word).toEqual({ ...recipe, title });
    // Caution has the icon of danger; every other pair differs.
    expect(seen("caution").icon).toBe(seen("danger").icon);
    expect(new Set([...types.map(([type]) => type), "tip", "important", "recipe"].map((word) => seen(word).icon)).size).toBe(8);
    // A title takes the name's place.
    expect(look(renderSafeMarkdown("> [!recipe] Pancakes & <jam>\n> Mix."))).toEqual({ ...recipe, title: "Pancakes &amp; &lt;jam&gt;" });
  });

  test("a word has up to 60 letters, digits, spaces, hyphens, and underscores", () => {
    const composed = "é".repeat(60);
    for (const word of ["a", "a".repeat(60), composed, composed.normalize("NFD"), "𝒜".repeat(60)])
      expect(scanMarkdownInfoBlock(`> [!${word}]`), word).not.toBeNull();
    for (const word of [
      "",
      " ",
      "a".repeat(61),
      "é".repeat(61),
      "🍰",
      "a🍰",
      "-a",
      "_a",
      " a",
      "a.b",
      "a/b",
      "a:b",
      "a[b",
      "a<b",
      'a"b',
      "a\\b",
    ])
      expect(scanMarkdownInfoBlock(`> [!${word}] Title\n> Body`), word).toBeNull();
  });

  test("a width and other additions neither show nor belong to the word", () => {
    const plain = renderSafeMarkdown("> [!recipe] Pancakes\n> Mix.");
    for (const head of [
      "[!recipe|1]",
      "[!recipe|100]",
      "[!recipe|0]",
      "[!recipe|101]",
      "[!recipe|50|50]",
      "[!recipe|wide]",
      "[!recipe]-",
      "[!recipe]+",
    ])
      expect(renderSafeMarkdown(`> ${head} Pancakes\n> Mix.`), head).toBe(plain);
  });

  test("everything else stays the quote it was", () => {
    const plain = new Marked();
    const blocks = new Marked(markdownInfoBlocks());
    for (const source of [
      "> [!recipe](https://example.com)",
      "> [!recipe][name]\n\n[name]: https://example.com",
      "> [!recipe]: https://example.com\n> Text",
      "> [![Photo](https://example.com/a.png)](https://example.com)\n> Text",
      "> ![Photo](https://example.com/a.png)",
      "> [!recipe]Pancakes",
      "> \\[!recipe] Pancakes",
      "> [ !recipe] Pancakes",
      "> [!recipe\n> ] Pancakes",
      "> Text\n> [!recipe] Pancakes",
      ">\n> [!recipe] Pancakes",
      ">     [!recipe] Code",
      "    > [!recipe] Code",
      "> > [!recipe] Pancakes\n> > Mix.",
      "- item\n  > [!recipe] Pancakes\n  > Mix.",
      "- > [!recipe] Pancakes",
      "```\n> [!recipe] Pancakes\n```",
      "<div>\n> [!recipe] Pancakes\n</div>",
      "[!recipe] Pancakes",
    ])
      expect(blocks.parse(source), source).toBe(plain.parse(source) as string);
  });

  test("a block goes as far as its quote, with lazy lines, and needs no blank line before it", () => {
    expect(scanMarkdownInfoBlock("> [!recipe] Pancakes\n> Mix\nand bake.\n\nAfter")).toEqual({
      type: "note",
      word: "recipe",
      title: "Pancakes",
      body: "Mix\nand bake.",
      length: "> [!recipe] Pancakes\n> Mix\nand bake.\n".length,
      closed: true,
    });
    for (const source of [">[!recipe] Pancakes\n>Mix.", ">\t[!recipe]\tPancakes\n>\tMix.", "   > [!recipe]  Pancakes  \n> Mix."])
      expect(scanMarkdownInfoBlock(source), source).toMatchObject({
        word: "recipe",
        title: "Pancakes",
        body: expect.stringMatching(/^ *Mix\.$/),
      });
    expect(renderSafeMarkdown("Intro\n> [!recipe]\n> Mix.\n\nOutro")).toBe(
      `<p>Intro</p>\n${renderMarkdownInfoBlock({ type: "note", word: "recipe", bodyHtml: "<p>Mix.</p>\n" })}<p>Outro</p>\n`,
    );
    // Two quotes without a blank line between them are one quote in Markdown.
    expect(renderSafeMarkdown("> [!recipe]\n> Mix.\n> [!tip]\n> Rest.").match(/<aside /g)).toHaveLength(1);
    expect(renderSafeMarkdown("> [!recipe]\n> > Quoted\n>\n> ```\n> > code\n> ```")).toContain(
      "<blockquote>\n<p>Quoted</p>\n</blockquote>\n<pre><code>&gt; code\n</code></pre>",
    );
    expect(renderSafeMarkdown("> [!recipe]")).toBe(renderMarkdownInfoBlock({ type: "note", word: "recipe", bodyHtml: "" }));
  });

  test("a quote inside a block keeps its text when a line without a sign goes on with it", () => {
    for (const [lines, body, bodyHtml] of [
      [
        ["> > First words", "> > second line", "last line"],
        "> First words\n> second line\nlast line",
        "<blockquote>\n<p>First words\nsecond line\nlast line</p>\n</blockquote>\n",
      ],
      [
        ["> > First words", "> > > second line", "> > > third line", "last line", "> Below"],
        "> First words\n> > second line\n> > third line\nlast line\nBelow",
        "<blockquote>\n<p>First words</p>\n<blockquote>\n<p>second line\nthird line\nlast line\nBelow</p>\n</blockquote>\n</blockquote>\n",
      ],
    ] as const) {
      const source = ["> [!note] Call", ...lines].join("\n");
      expect(scanMarkdownInfoBlock(source)?.body).toBe(body);
      expect(renderSafeMarkdown(source)).toBe(renderMarkdownInfoBlock({ type: "note", word: "note", title: "Call", bodyHtml }));
    }
  });

  test("a line without a sign that looks like an underline or a part of a table goes on with the text of the block", () => {
    for (const line of ["===", "---|---"]) {
      const bodyHtml = `<p>First words\n${line}\nlast line</p>\n`;
      expect(renderSafeMarkdown(`> [!note]\n> First words\n${line}\nlast line`), line).toBe(
        renderMarkdownInfoBlock({ type: "note", word: "note", bodyHtml }),
      );
    }
  });

  test.each([
    ["-- \nAnna", "<p>-- \nAnna</p>\n"],
    ["|  |  |\n|---|---|\n| 1 | 2 |", "<p>|  |  |\n|---|---|\n| 1 | 2 |</p>\n"],
    ["===\n===", "<p>===\n===</p>\n"],
    [">     code\n===", "<pre><code>code\n</code></pre>\n<p>===</p>\n"],
  ])("lines without a sign directly below the title start the text of the block: %j", (lines, bodyHtml) => {
    expect(renderSafeMarkdown(`> [!note] Box\n${lines}`)).toBe(
      renderMarkdownInfoBlock({ type: "note", word: "note", title: "Box", bodyHtml }),
    );
  });

  test.each([":::\n    see https://example.org/v4", "-- \n[a]: https://example.org/v4"])(
    "a link below such a line stays a link: %j",
    (lines) => {
      expect(renderSafeMarkdown(`> [!note] Box\n${lines}`)).toContain('href="https://example.org/v4"');
    },
  );

  test("a word or a title adds no HTML, whatever it holds", () => {
    const hostile = [
      '"><img src=x onerror=alert(1)>',
      "' onmouseover='alert(1)",
      '<svg class="k2b-callout__icon" onload=alert(1)><path d="M0 0"/></svg>',
      '<aside data-tone="danger" data-color="red">',
      "\u202e\u2066[!danger]\u2069",
      `<${"b".repeat(10_000)}>`,
    ];
    const shape = (html: string) => html.replace(/>[^<]*</g, "><");
    const expected = shape(renderSafeMarkdown("> [!recipe] Title\n> Body"));
    for (const text of hostile) {
      expect(shape(renderSafeMarkdown(`> [!recipe] ${text}\n> Body`)), text).toBe(expected);
      if (!/[[\]]/.test(text)) expect(shape(renderSafeMarkdown(`> [!recipe|${text}] Title\n> Body`)), text).toBe(expected);
      expect(renderSafeMarkdown(`> [!${text}] Title\n> Body`), text).not.toContain("<aside");
      // Who calls the renderer with words of its own gets the same protection.
      expect(shape(renderMarkdownInfoBlock({ type: "note", word: text, title: "Title", bodyHtml: "<p>Body</p>\n" })), text).toBe(expected);
      expect(shape(renderMarkdownInfoBlock({ type: "note", word: text, bodyHtml: "<p>Body</p>\n" })), text).toBe(expected);
    }
  });

  test("the finder reports every block that is drawn, in both forms, with its place in the source", () => {
    const source = [
      "# Title",
      ":::info Old",
      "> [!inside] stays a quote",
      ":::",
      "> [!recipe] Pancakes",
      "> Mix.",
      "",
      "- item",
      "",
      "  > [!nested]",
      "",
      "> plain quote",
      "",
      "Text",
      ">[!tip]",
      "lazy",
      "",
      "```",
      "> [!code]",
      "```",
    ];
    for (const lineEnd of ["\n", "\r\n"]) {
      const text = source.join(lineEnd);
      const found = findMarkdownInfoBlocks(text);
      expect(
        found.map(({ from, length }) =>
          text
            .slice(from, from + length)
            .trimEnd()
            .split(lineEnd),
        ),
      ).toEqual([source.slice(1, 4), source.slice(4, 6), source.slice(14, 16)]);
      for (const { from, ...block } of found) expect(scanMarkdownInfoBlock(text.slice(from))).toEqual(block);
      expect(renderSafeMarkdown(text).match(/<aside /g)).toHaveLength(found.length);
    }
    expect(findMarkdownInfoBlocks("> quote\n\nText")).toEqual([]);
  });

  test("long and repeated openers take linear time", () => {
    for (const source of [
      "> [!".repeat(5_000),
      "> [!\n".repeat(4_000),
      "> [!a]\n".repeat(3_000),
      `> [!${"a".repeat(20_000)}]`,
      `> [!a|${"|".repeat(20_000)}]`,
      `> [!a]${" ".repeat(20_000)}x`,
      "> [!a] b\n> c\n\n".repeat(1_500),
      "[".repeat(20_000),
    ]) {
      const started = performance.now();
      findMarkdownInfoBlocks(source);
      scanMarkdownInfoBlock(source);
      expect(performance.now() - started, source.slice(0, 20)).toBeLessThan(1_000);
    }
  });
});
