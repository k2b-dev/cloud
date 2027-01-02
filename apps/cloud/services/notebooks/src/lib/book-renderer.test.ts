import { describe, expect, spyOn, test } from "bun:test";
import { cloudAiChartTable } from "@k2b/cloud/ai/browser";
import { markdown } from "@k2b/cloud/shared";
import * as chartBlocks from "@k2b/editor/markdown/lib/chart-blocks";
import { notebookChartTableHtml, parseNotebookChartBlocks, renderNotebookChartFigure } from "@k2b/editor/markdown/lib/chart-blocks";
import { renderMarkdownInfoBlock } from "@k2b/ui";
import katex from "katex";
import { DOCUMENTED_IMAGE_FORMS } from "../../../../../../packages/editor/src/markdown/lib/markdown-image.fixtures";
import type { NoteQueryResult } from "../service/note-query";
import { renderNotebookBook, sanitizeNotebookBookHtml } from "./book-renderer";
import { bookRendererMessages } from "./book-renderer-messages";
import { notebookChartOptions } from "./chart-options";

const render = (markdown: string, locale = "en", queryResults?: ReadonlyMap<number, NoteQueryResult>) =>
  renderNotebookBook({ markdown, notebookId: "ABC123", locale, queryResults });
const sanitize = (html: string) => sanitizeNotebookBookHtml(html, (href) => href);

describe("documented Book image forms", () => {
  for (const fixture of DOCUMENTED_IMAGE_FORMS) {
    test(fixture.name, () => {
      const { html } = render(fixture.markdown);
      const images = html.match(/<img\b[^>]*>/g) ?? [];
      expect(images).toHaveLength(1);
      const img = images[0]!;
      const src = fixture.href.startsWith("attach://") ? "/api/notebooks/ABC123/attachments/GHI789/content?v=1" : fixture.href;
      expect(img).toContain(`src="${src}"`);
      expect(img).toContain(`alt="${fixture.alt}"`);
      for (const attribute of ["width", "height", "title"] as const) {
        if (fixture[attribute] === null) expect(img).not.toContain(` ${attribute}=`);
        else expect(img).toContain(` ${attribute}="${fixture[attribute]}"`);
      }
      // A height alone needs an explicit height, because Book's image style otherwise keeps `height: auto`.
      if (fixture.height !== null && fixture.width === null) expect(img).toContain(`style="height:${fixture.height}px"`);
      else expect(img).not.toContain("style=");
      for (const markdown of [fixture.markdown, `[${fixture.markdown}](https://example.test)`, `# ${fixture.markdown}`]) {
        const print = renderNotebookBook({ markdown, notebookId: "ABC123", locale: "en", print: true });
        // Content behind session URLs disappears in server-side exports: hand the service slots instead.
        for (const unsafe of ['src="/', 'href="/', "/api/", "/app/", "attach://", "url(/"]) expect(print.html).not.toContain(unsafe);
        expect(print.html).not.toContain("notebook-book-image-link");
        expect(print.images).toHaveLength(1);
        expect(print.images[0]).toMatchObject({
          href: fixture.href,
          alt: fixture.alt,
          title: fixture.title,
          width: fixture.width,
          height: fixture.height,
          omissionIndex: 0,
        });
        expect(print.html).toContain(print.images[0]!.token);
        expect(print.omissions).toEqual([]);
        if (markdown.startsWith("#")) expect(print.headings[0]).toMatchObject({ id: "heading-floor-plan", text: fixture.alt });
      }
      const browserPrint = renderNotebookBook({
        markdown: fixture.markdown,
        notebookId: "ABC123",
        locale: "en",
        print: true,
        browserImages: true,
      });
      expect(browserPrint.images).toEqual([]);
      expect(browserPrint.html).not.toContain("NOTEBOOKBOOKSLOT");
      expect(browserPrint.html).toContain(`src="${src}"`);
      expect(browserPrint.html).toContain(`alt="${fixture.alt}"`);
      expect(render(fixture.markdown).images).toEqual([]);
    });
  }

  test("a sized image inside a link keeps one outer link", () => {
    const { html } = render("[![B](attach://GHI789 =64x)](https://example.test)");
    expect(html.match(/<a\b/g)).toHaveLength(1);
    expect(html.match(/<img\b/g)).toHaveLength(1);
    expect(html).toMatch(/<a[^>]*href="https:\/\/example.test"[^>]*><img[^>]*width="64"[^>]*\/><\/a>/);
  });

  test("sized image titles are escaped and unsafe URLs show only escaped alt text", () => {
    expect(render('![Plan](attach://GHI789 =400x "<floor> & ground")').html).toContain('title="&lt;floor&gt; &amp; ground"');
    const unsafe = render('![<unsafe>](javascript:alert =400x "title")').html;
    expect(unsafe).not.toContain("<img");
    expect(unsafe).toContain("&lt;unsafe&gt;");
  });
});

const result: NoteQueryResult = {
  columns: ["$title"],
  items: [
    {
      id: "DEF456",
      title: "Handbook",
      href: "/app/notebooks/ABC123/notes/DEF456",
      values: { $title: "Handbook", $tags: ["Team/News"], "profile.owner": "Ada", $created: "2026-09-01T10:00:00Z" },
    },
  ],
  total: 3,
  limit: 1,
  truncated: true,
  diagnostics: [],
};

describe("Notebook Book HTML", () => {
  test("highlight preserves nested formatting, links and math", () => {
    const { html } = render("==**Important** [Guide](note://DEF456) $x$==");
    expect(html).toContain("<mark><strong>Important</strong>");
    expect(html).toContain('href="/app/notebooks/ABC123/notes/DEF456?mode=book"');
    expect(html).toContain('class="katex"');
    expect(html).not.toContain("NOTEBOOKBOOKSLOT");
    const linked = render("[==#team==](https://example.test)").html;
    expect(linked.match(/<a /g)).toHaveLength(1);
    // A link label cannot hold a link: the inner one stays the link and the outer brackets stay text.
    const nested = render("[==[Inner](note://DEF456)==](https://example.test)").html;
    expect(nested).not.toMatch(/<a\b[^>]*>(?:(?!<\/a>)[\s\S])*<a\b/);
    expect(nested).toContain(
      '<mark><a class="k2b-reference" data-reference="note" aria-label="Note: Inner" href="/app/notebooks/ABC123/notes/DEF456?mode=book">',
    );
    expect(nested).toContain("Inner</a></mark>");
  });

  test("image alt text uses plain inline labels without double escaping or HTML slots", () => {
    for (const dimensions of ["", " =120x80"]) {
      const { html, headings } = render(`:::toc\n:::\n\n# ![**Logo** &amp; $x$](https://example.test/logo.png${dimensions})`);
      expect(headings[0]?.text).toBe("Logo & x");
      expect(html).toContain('alt="Logo &amp; x"');
      expect(html).not.toContain("&amp;amp;");
      expect(html).not.toContain("NOTEBOOKBOOKSLOT");
      expect(html).not.toContain('class="katex"');
    }
  });

  test("image headings use alt text for accessible TOC labels and anchors", () => {
    const { html, headings } = render(":::toc\n:::\n\n# ![Logo & handbook](https://example.test/logo.png)");
    expect(headings[0]).toMatchObject({ text: "Logo & handbook", id: "heading-logo-handbook" });
    expect(html).toContain('href="#heading-logo-handbook">Logo &amp; handbook</a>');
  });
  test("fence-looking source cannot expose directives or generated markers", () => {
    for (const marker of ["```", "~~~"]) {
      const markdown = `${marker}md\n${marker}not-a-closing-fence\n:::query\nsource: notes\n:::\n${marker}`;
      const document = render(markdown);
      expect(document.blocks).toEqual([]);
      expect(document.html).toContain(":::query\nsource: notes\n:::");
      expect(document.html).not.toContain("NOTEBOOKBOOKSLOT");
    }
  });

  test("indented code keeps directives literal", () => {
    for (const indent of ["    ", "\t"]) {
      const document = render(`${indent}:::query\n${indent}source: notes\n${indent}:::`);
      expect(document.blocks).toEqual([]);
      expect(document.html).toContain("<pre><code>");
      expect(document.html).toContain(":::query\nsource: notes\n:::");
      expect(document.html).not.toContain("diagnostic");
    }
  });

  test("notice code examples cannot prematurely close the notice", () => {
    const document = render(":::info\n```text\n:::\n```\nStill inside\n:::\n\nOutside");
    expect(document.html).toContain('<pre><code class="language-text">:::</code></pre>');
    expect(document.html).toContain("<p>Still inside</p>");
    expect(document.html.indexOf("Still inside")).toBeLessThan(document.html.indexOf("</aside>"));
    expect(document.html.indexOf("Outside")).toBeGreaterThan(document.html.indexOf("</aside>"));
    expect(document.html).not.toContain("NOTEBOOKBOOKSLOT");
  });

  test("block previews are exact sanitized excerpts of the same document", () => {
    const document = render("# Guide\n\n:::toc\n:::\n\n:::query\nsource: notes\n:::", "de", new Map([[6, result]]));
    expect(document.blocks.map(({ line }) => line)).toEqual([3, 6]);
    for (const block of document.blocks) expect(document.html).toContain(block.html);
    expect(document.blocks[0]!.html).toContain('href="#heading-guide"');
    expect(document.headings[0]).toMatchObject({ id: "heading-guide", line: 1 });
    expect(document.blocks[1]!.html).not.toContain("NOTEBOOKBOOKSLOT");
  });

  test("preview source positions never point to headings inside code or nested Markdown", () => {
    const document = render("```md\n# Same\n```\n\n> # Same\n\n:::info\n# Same\n:::\n\n# Same\n\nTitle\n=====");
    // A notice's own headings keep their exact line; a quoted heading has none.
    expect(document.headings.map(({ line }) => line)).toEqual([undefined, 8, 11, 13]);
    const notice = render(":::warning\n\nText\n\n## Restore\nMore\n### Steps ###\n\n> ## Quoted\n:::\n\n## Restore");
    expect(notice.headings.map(({ id, line }) => [id, line])).toEqual([
      ["heading-restore", 5],
      ["heading-steps", 7],
      ["heading-quoted", undefined],
      ["heading-restore-2", 12],
    ]);
  });

  test("invalid directives retain visible preview diagnostics without executable HTML", () => {
    const document = render(":::query\nsource: <img src=x onerror=alert(1)>\n:::\n\n:::toc\nmax-depth: 42", "de");
    expect(document.blocks).toHaveLength(2);
    for (const block of document.blocks) {
      expect(block.html).toContain("Ungültiger Block");
      expect(block.html).not.toContain("<img");
      expect(document.html).toContain(block.html);
    }
  });

  test("a paged query shows one page with page buttons, and its last page keeps the height of a full one", () => {
    const item = (index: number) => ({
      id: `N${String(index).padStart(5, "0")}`,
      href: `/app/notebooks/ABC123/notes/N${String(index).padStart(5, "0")}`,
      title: `Page ${index}`,
      values: { $title: `Page ${index}` },
    });
    const page = (offset: number, count: number): NoteQueryResult => ({
      columns: ["$title"],
      items: Array.from({ length: count }, (_, index) => item(offset + index)),
      total: 1362,
      limit: 20,
      offset,
      truncated: true,
      diagnostics: [],
    });
    const html = (result: NoteQueryResult, locale = "en") =>
      render(":::query\nsource: notes\n:::", locale, new Map([[1, result]])).blocks[0]!.html;

    const first = html(page(0, 20));
    expect(first).toContain('aria-label="Pages of this list"');
    expect(first).toContain(">1–20 of 1,362</span>");
    expect(first).toMatch(/<button[^>]*data-query-page="0"[^>]*disabled/);
    expect(first).toMatch(/<button[^>]*data-query-line="1"[^>]*data-query-page="2"[^>]*aria-label="Next page"/);
    expect(first).not.toContain("notebook-query-filler");

    const last = html(page(1360, 2), "de");
    expect(last).toContain(">1.361–1.362 von 1.362</span>");
    expect(last).toMatch(/<button[^>]*data-query-page="70"[^>]*disabled/);
    // Two rows and 18 blank ones that screen readers skip.
    expect(last.match(/<li class="notebook-query-filler" aria-hidden="true">/g)).toHaveLength(18);

    const table = render(
      ":::query\nsource: notes\ncolumns:\n  - $title\n  - $updated\n:::",
      "en",
      new Map([[1, { ...page(1360, 2), columns: ["$title", "$updated"] }]]),
    ).blocks[0]!.html;
    expect(table.match(/<tr class="notebook-query-filler" aria-hidden="true"><td colspan="2">/g)).toHaveLength(18);
  });

  test("a query that fits one page, or one rendered for a PDF, shows no page buttons", () => {
    const one = render(
      ":::query\nsource: notes\n:::",
      "en",
      new Map([[1, { ...result, total: 1, limit: 20, truncated: false, offset: 0 }]]),
    ).blocks[0]!.html;
    expect(one).not.toContain("notebook-query-pager");
    const pdf = render(":::query\nsource: notes\n:::", "en", new Map([[1, { ...result, total: 300, truncated: true }]])).blocks[0]!.html;
    expect(pdf).not.toContain("notebook-query-pager");
    expect(pdf).toContain("Showing");
  });

  test("editor previews retain their presentation mode on query note and tag links", () => {
    for (const linkMode of ["write", "readonly"] as const) {
      const document = renderNotebookBook({
        markdown: ":::query\nsource: notes\ncolumns:\n  - $title\n  - $tags\n:::",
        notebookId: "ABC123",
        locale: "en",
        linkMode,
        queryResults: new Map([[1, result]]),
      });
      expect(document.blocks[0]!.html).toContain(`notes/DEF456?mode=${linkMode}`);
      expect(document.blocks[0]!.html).toContain(`tags/team%2Fnews?mode=${linkMode}`);
      expect(document.blocks[0]!.html).not.toContain("mode=book");
    }
  });

  test("renders standard Markdown and stable collision-free heading anchors", () => {
    const md = "# Handbook\n\n## Hello\n\n**bold** *italic* ~~old~~ `code`\n\n## Hello\n\n## Hello 2\n\n> Quote\n\n- one\n- two\n\n---";
    const first = render(md);
    expect(first.html).toContain("<strong>bold</strong>");
    expect(first.html).toContain("<em>italic</em>");
    expect(first.html).toContain("<del>old</del>");
    expect(first.html).toContain("<blockquote>");
    expect(new Set(first.headings.map((heading) => heading.id)).size).toBe(4);
    expect(first.headings.map((heading) => heading.id)).toEqual([
      "heading-handbook",
      "heading-hello",
      "heading-hello-2",
      "heading-hello-2-2",
    ]);
    expect(render(md)).toEqual(first);
  });

  test("TOC sees following headings and respects min/max depth", () => {
    const { html } = render(":::toc\nmin-depth: 2\nmax-depth: 2\n:::\n\n# Intro\n\n## Second\n\n### Third");
    expect(html).toContain('class="notebook-book-toc"');
    expect(html).toContain('href="#heading-second"');
    expect(html).not.toContain('href="#heading-intro"');
    expect(html).not.toContain('href="#heading-third"');
    expect(html).not.toContain("data-book-toc");
  });

  test("empty and malformed TOCs remain visible and localized", () => {
    expect(render(":::toc\n:::", "de").html).toContain("Keine Überschriften");
    expect(render(":::toc\nmax-depth: 9\n:::", "de").html).toContain("Ungültiger Block");
  });

  test("queries use list by default and preserve Book navigation", () => {
    const { html } = render(":::query\nsource: notes\n:::", "en", new Map([[1, result]]));
    expect(html).toContain("<ul>");
    expect(html).not.toContain("<table");
    expect(html).toContain('href="/app/notebooks/ABC123/notes/DEF456?mode=book"');
    expect(html).toContain("Showing 1 of 3 notes.");
  });

  test("queries use selected table columns without evaluating property contents", () => {
    const md = ":::query\nsource: notes\ncolumns:\n  - $title\n  - profile.owner\n  - $tags\n  - $created\n:::";
    const { html } = render(md, "de", new Map([[1, result]]));
    expect(html).toContain('<th scope="col">Titel</th>');
    expect(html).toContain("profile.owner");
    expect(html).toContain("<td>Ada</td>");
    expect(html).toContain("/tags/team%2Fnews?mode=book");
    expect(html).toContain('<time datetime="2026-09-01T10:00:00Z">');
    expect(html).toContain("1 von 3 Notizen");
  });

  test("query failures do not leak result contents and empty is distinct", () => {
    const md = ":::query\nsource: notes\n:::";
    expect(render(md).html).toContain("unavailable");
    expect(render(md, "en", new Map([[1, { ...result, diagnostics: [{ code: "unavailable" }] }]])).html).not.toContain("Handbook");
    expect(render(md, "en", new Map([[1, { ...result, items: [], total: 0 }]])).html).toContain("No matching notes");
    expect(render(":::query\nsource: secrets\n:::").html).toContain("Invalid block");
  });

  test("a version preview shows each query's definition instead of results", () => {
    const md = ":::query\nsource: notes\n:::\n\n:::query\nsource: secrets\n:::";
    const { html } = renderNotebookBook({ markdown: md, notebookId: "ABC123", locale: "en", querySource: true });
    expect(html).toContain("<pre><code>:::query\nsource: notes\n:::</code></pre>");
    expect(html).not.toContain("unavailable");
    // An invalid query still says so.
    expect(html).toContain("Invalid block");
  });

  test("separate identical query directives keep their own line-keyed results", () => {
    const md = ":::query\nsource: notes\n:::\n\n:::query\nsource: notes\n:::";
    const { html } = render(
      md,
      "en",
      new Map([
        [1, result],
        [5, { ...result, items: [] }],
      ]),
    );
    expect(html).toContain("Handbook");
    expect(html).toContain("No matching notes");
  });

  test("typed data, named sections and notices retain notebook presentation", () => {
    const md =
      "@profile\n:::data\nowner: Ada\nactive: true\ncount: 3\nroles:\n  - Team\n  - false\n:::\n\n@process\n## Process\n\n:::warning\n**Read** [this](note://DEF456)\n:::";
    const { html } = render(md, "de");
    expect(html).toContain('id="block-profile"');
    expect(html).toContain("md-data-grid");
    expect(html).toContain("md-data-chip");
    expect(html).toContain('id="block-process"');
    expect(html).toContain('data-tone="warning"');
    expect(html).toContain("Warnung");
    expect(html).toContain("<strong>Read</strong>");
    expect(html).not.toContain("scripts");
  });

  test("notices are the shared info block of every Markdown view", () => {
    for (const locale of ["en", "de"]) {
      for (const type of ["note", "info", "success", "warning", "danger"] as const) {
        const { html } = render(`:::${type}\nBody\n:::`, locale);
        expect(html).toBe(renderMarkdownInfoBlock({ type, bodyHtml: "<p>Body</p>\n", locale }));
        expect(html.match(/<svg class="k2b-callout__icon" aria-hidden="true"/g)).toHaveLength(1);
      }
    }
    expect(render(":::note\nBody\n:::", "de").html).toContain('<span class="k2b-sr-only">Notiz: </span>');
  });

  test("a quote with any word is the same info block, with its links, headings and attachments", () => {
    for (const locale of ["en", "de"])
      for (const [word, title] of [
        ["NOTE", undefined],
        ["tip", undefined],
        ["recipe", undefined],
        ["recipe", "Pancakes <jam>"],
      ] as const)
        expect(render(`> [!${word}]${title ? ` ${title}` : ""}\n> Body`, locale).html).toBe(
          renderMarkdownInfoBlock({ type: "note", word, title, bodyHtml: "<p>Body</p>\n", locale }),
        );
    const body = ["See [this](note://DEF456) and ![Map](attach://GHI789).", "", "## Steps", "", "- [ ] Mix", "", "> Quoted"];
    const quote = render(`Intro\n\n> [!recipe] Pancakes\n${body.map((line) => `> ${line}`).join("\n")}\n\n## After`);
    const old = render(`Intro\n\n:::note Pancakes\n${body.join("\n")}\n:::\n\n## After`);
    const inside = (html: string) => html.match(/<div class="k2b-notice-card__body">([\s\S]*)<\/aside>/)?.[1];
    expect(inside(quote.html)).toBe(inside(old.html)!);
    expect(quote.headings.map(({ id, line }) => [id, line])).toEqual([
      ["heading-steps", 6],
      ["heading-after", 12],
    ]);
  });

  test("a notice title is the visible heading, as in every Markdown view", () => {
    const { html } = render(":::warning Before <deleting>\nBody\n:::", "de");
    expect(html).toBe(renderMarkdownInfoBlock({ type: "warning", title: "Before <deleting>", bodyHtml: "<p>Body</p>\n" }));
    expect(html).toContain('<p class="k2b-notice-card__title">Before &lt;deleting&gt;</p>');
    expect(html).not.toContain("Warnung");
  });

  test("other SVG tags and stray paths are discarded without losing their ordinary content", () => {
    for (const attrs of ["", 'class="fixed inset-0"', 'class="k2b-callout__icon extra"', 'class=" k2b-callout__icon"']) {
      for (const close of ["</svg>", ""]) {
        const html = sanitize(`<svg width="2000" height="2000" ${attrs}><path d="M0 0"/>Inside <strong>bold</strong>${close} After`);
        expect(html).not.toContain("<svg");
        expect(html).not.toContain("<path");
        expect(html).toContain("Inside <strong>bold</strong>");
        expect(html).toContain("After");
      }
    }
    expect(sanitize('<path d="M0 0"/> After')).not.toContain("<path");
  });

  test("forged callout SVG uses fixed attributes and keeps only paths, without foreign content", () => {
    const html = sanitize(
      '<p><svg class="k2b-callout__icon" width="2000" height="2000" fill="red" aria-hidden="false" viewBox="0 0 2000 2000" style="color:red" onload="alert(1)" id="smuggled" data-tone="danger">SVG text<path d="M12 9v4" style="fill:red" onclick="alert(2)" class="smuggled"/><circle cx="12" r="10"/><a href="https://example.com">SVG link</a><title>SVG name</title><g><path d="hidden"/></g><svg><path d="nested"/></svg><foreignObject><strong>Foreign text</strong></foreignObject></svg></p>',
    );
    expect(html.trim()).toBe(
      '<p><svg class="k2b-callout__icon" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4"></path></svg></p>',
    );
  });

  test("a warning keeps exactly one genuine icon and its paths", () => {
    const { html } = render(":::warning\nBody\n:::");
    expect(html.match(/<svg\b/g)).toHaveLength(1);
    expect(html.match(/<path\b/g)).toHaveLength(3);
    expect(html).toContain('<path d="M12 9v4"></path>');
    expect(html).toBe(renderMarkdownInfoBlock({ type: "warning", bodyHtml: "<p>Body</p>\n" }));
  });

  test("invalid and unclosed data is not silently discarded", () => {
    expect(render(":::data\nbroken\n:::").html).toContain("Invalid block");
    const { html } = render(":::data\nkey: value");
    expect(html).toContain("Invalid block");
    expect(html).toContain("key: value");
  });

  test("tables use the existing formula engine and progress semantics", () => {
    // Mail's opt-in renderer must not alter Notebook's formula output in the same process.
    expect(markdown.renderSync("| Value |\n| --- |\n| =2*2 |", { links: "plain", output: "email" })).toContain("=2*2");
    const { html } = render("| Item | Value | Twice |\n| --- | ---: | ---: |\n| A | 2 | =Value*2 |\n| B | 3 | =Value*2 |");
    expect(html).toContain('class="md-table"');
    expect(html).toContain("md-formula-ok");
    expect(html).toContain("</i>4</span>");
    expect(html).toContain("</i>6</span>");
  });

  test("header-off tables hide only the empty GFM header and preserve all body rows", () => {
    const { html } = render("|   |   |\n| --- | ---: |\n| Item | Value |\n| Paper | 12 |");
    expect(html).not.toContain("<thead>");
    expect(html).not.toContain("<th ");
    for (const value of ["Item", "Value", "Paper", "12"]) expect(html).toContain(`>${value}</span>`);
    expect(html).toContain("md-align-right");
    expect(render("|   | Value |\n| --- | --- |\n| Paper | 12 |").html).toContain("<thead>");
  });

  test("formula values and table links remain escaped and use Book URLs", () => {
    const { html } = render("| Link | Tag |\n| --- | --- |\n| [Note](note://DEF456) | #team |");
    expect(html).toContain("/notes/DEF456?mode=book");
    expect(html).toContain("/tags/team?mode=book");
  });

  test("note links, attachment links and sized images resolve to scoped endpoints", () => {
    const { html } = render(
      "[Note](note://DEF456) [File](attach://GHI789)\n\n![Photo](attach://GHI789 =320x200)\n\n![remote](https://example.test/a.png)",
    );
    expect(html).toContain("/notes/DEF456?mode=book");
    expect(html).toContain("/api/notebooks/ABC123/attachments/GHI789/content?v=1");
    expect(html).toContain('width="320" height="200"');
    expect(html).toContain('loading="lazy"');
  });

  test("attached images link to their file, so Book can open them, while remote and linked images stay as they are", () => {
    const { html } = render(
      "![Floor plan](attach://GHI789)\n\n![Logo](attach://JKL012 =64x)\n\n![remote](https://example.test/a.png)\n\n[![Badge](attach://MNO345)](https://example.test)",
    );
    expect(html).toContain(
      '<a class="notebook-book-image-link" href="/api/notebooks/ABC123/attachments/GHI789/content?v=1"><img class="notebook-book-image"',
    );
    expect(html).toContain('<a class="notebook-book-image-link" href="/api/notebooks/ABC123/attachments/JKL012/content?v=1"><img');
    expect(html).not.toContain('notebook-book-image-link" href="https://example.test/a.png"');
    // An image that is already a link's label keeps that link, a plain one without a second link inside it.
    expect(html).toContain('<a rel="noopener noreferrer" href="https://example.test"><img class="notebook-book-image"');
    expect(html.match(/notebook-book-image-link/g)).toHaveLength(2);
  });

  test("an attached image without text still gives its link a name", () => {
    const { html } = render("![](attach://GHI789)\n\n![](attach://JKL012 =64x)");
    expect(html).toContain(
      '<a class="notebook-book-image-link" aria-label="Image" href="/api/notebooks/ABC123/attachments/GHI789/content?v=1"><img class="notebook-book-image" src="/api/notebooks/ABC123/attachments/GHI789/content?v=1" alt=""',
    );
    expect(html).toContain(
      '<a class="notebook-book-image-link" aria-label="Image" href="/api/notebooks/ABC123/attachments/JKL012/content?v=1"><img class="notebook-book-image" src="/api/notebooks/ABC123/attachments/JKL012/content?v=1" alt=""',
    );
    expect(render("![](attach://GHI789)", "de").html).toContain('aria-label="Bild"');
    // An image with text names its link itself.
    expect(render("![Floor plan](attach://GHI789)").html).not.toContain("aria-label");
  });

  test("tags are links outside code and link labels", () => {
    const { html } = render("#team/News `#code` [#label](https://example.test)");
    expect(html).toContain("/tags/team%2Fnews?mode=book");
    expect(html).not.toContain("/tags/code");
    expect(html).not.toContain("/tags/label");
    expect(html).toContain('class="notebook-book-tag"');
  });

  test("a tag stands at the start of a line or after a space, as in the editor", () => {
    const tags = (markdown: string) =>
      [...render(markdown).html.matchAll(/class="notebook-book-tag"[^>]*>#([^<]*)</g)].map((match) => match[1]);
    expect(tags("#one at the start, then #two and\n#three on its own line")).toEqual(["one", "two", "three"]);
    expect(tags("- #one\n- **bold** #two\n\n> #three\n\n| #four |\n| --- |\n| a #five |")).toEqual(["one", "two", "three", "four", "five"]);
    // right after another sign it is text of the note, which the notebook does not list as a tag either
    expect(tags("**#bold** *#italic* ~~#struck~~ **bold**#behind ***#both***")).toEqual([]);
    expect(render("**#bold**").html).toContain("<strong>#bold</strong>");
    // the line before a tag keeps its break
    expect(render("Line\n#tag").html).toMatch(/<p>Line<br \/><a class="notebook-book-tag"/);
  });

  test("every line of a quote carries its mark, no other line does", () => {
    const { html } = render("> One\n> Two\n\nThree\nFour");
    expect(html).toContain('One<br /><span class="notebook-book-quote-line"></span>Two');
    expect(html).toContain("Three<br />Four");
  });

  test("note links to a heading open the note at the heading's Book id", () => {
    const { html } = render(
      "[Restore](note://DEF456#restore) [Steps](note://DEF456#Backup%20&%20Restore) [Top](note://DEF456#---)\n\n| Link |\n| --- |\n| [Cell](note://DEF456#restore) |",
    );
    expect(html).toContain(
      '<a class="k2b-reference" data-reference="heading" aria-label="Heading: Restore" href="/app/notebooks/ABC123/notes/DEF456?mode=book#heading-restore"><i class="k2b-reference__icon ti ti-hash" aria-hidden="true"></i>Restore</a>',
    );
    expect(html).toContain('href="/app/notebooks/ABC123/notes/DEF456?mode=book#heading-backup-restore"');
    // An anchor without a heading slug opens the note at its top.
    expect(html).toContain('href="/app/notebooks/ABC123/notes/DEF456?mode=book">');
    expect(html.match(/#heading-restore"/g)).toHaveLength(2);
    expect(html).not.toContain("note://");
    // The anchor never carries markup or a script into the link.
    const hostile = render('[x](note://DEF456#"><script>alert(1)</script>) [y](note://DEF456#javascript:alert(1))').html;
    expect(hostile).not.toContain("<script");
    expect(hostile).toContain('href="/app/notebooks/ABC123/notes/DEF456?mode=book#heading-javascript-alert-1"');
    expect(render("[Note](note://DEF456#restore)", "en").html).toContain("#heading-restore");
    expect(
      renderNotebookBook({ markdown: "[Note](note://DEF456#restore)", notebookId: "ABC123", locale: "en", print: true }).html,
    ).toContain('data-reference="heading" aria-label="Heading: Note" href="/app/notebooks/ABC123/notes/DEF456?mode=book#heading-restore"');
  });

  test("note badges preserve inline labels and titles without styling external links as notes", () => {
    const { html } = render('[**Guide**](note://DEF456 "Open guide") [Website](https://example.test)');
    expect(html).toContain('class="k2b-reference" data-reference="note" aria-label="Note: Guide" title="Open guide"');
    expect(html).toContain('<i class="k2b-reference__icon ti ti-file-text" aria-hidden="true"></i><strong>Guide</strong>');
    expect(html).toContain(
      '<a class="k2b-text-link" data-link="web" aria-label="Website (example.test)" rel="noopener noreferrer" href="https://example.test">Website<span class="k2b-text-link__host" aria-hidden="true">example.test</span><i class="k2b-text-link__external ti ti-arrow-up-right" aria-hidden="true"></i></a>',
    );
  });

  test("references name their type and, for a heading in another note, that note first", () => {
    const references = {
      notes: new Map([["DEF456", "Farbsystem"]]),
      attachments: new Map([
        ["PDF001", { filename: "Markenrichtlinien-2026.pdf", sizeBytes: 4_200_000 }],
        ["AFD001", { filename: "brand-guidelines.afdesign", sizeBytes: 18_400_000 }],
      ]),
    };
    const { html } = renderNotebookBook({
      markdown: [
        "Siehe [Akzentfarbe](note://DEF456#akzentfarbe), [Kickoff](note://DEF456), [oben](note://SELF01#start) und [Vorlage](attach://AFD001). Fragen an a@b.de, Aufgabe [Freigabe](/app/spaces/Space1?item=Item01).",
        "",
        "[Markenrichtlinien-2026.pdf](attach://PDF001)",
        "[unbekannt.zip](attach://ZIP001)",
      ].join("\n"),
      notebookId: "ABC123",
      noteId: "SELF01",
      locale: "de",
      references,
    });
    expect(html).toContain(
      'data-reference="heading" aria-label="Überschrift: Farbsystem › Akzentfarbe" href="/app/notebooks/ABC123/notes/DEF456?mode=book#heading-akzentfarbe"><i class="k2b-reference__icon ti ti-hash" aria-hidden="true"></i><span class="k2b-reference__document">Farbsystem ›</span> Akzentfarbe</a>',
    );
    expect(html).toContain('data-reference="note" aria-label="Notiz: Kickoff"');
    // A heading of the note itself needs no note in front of it.
    expect(html).toContain('data-reference="heading" aria-label="Überschrift: oben"');
    // The attachment's own name decides its type; the size shows only on a line of its own.
    expect(html).toContain('data-reference="design" aria-label="Designdatei: Vorlage"');
    expect(html).toContain('<i class="k2b-reference__icon ti ti-vector-bezier-2" aria-hidden="true"></i>Vorlage</a>');
    expect(html).toContain(
      'aria-label="PDF: Markenrichtlinien-2026.pdf, 4,2 MB" href="/api/notebooks/ABC123/attachments/PDF001/content?v=1"><i class="k2b-reference__icon ti ti-file-type-pdf" aria-hidden="true"></i>Markenrichtlinien-2026.pdf<span class="k2b-reference__size">4,2 MB</span></a>',
    );
    expect(html.match(/k2b-reference__size/g)).toHaveLength(1);
    // Without metadata the link text names the file.
    expect(html).toContain('data-reference="file" aria-label="Datei: unbekannt.zip"');
    expect(html).toContain('<a class="k2b-text-link" data-link="mail" href="mailto:a@b.de">a@b.de</a>');
    expect(html).toContain('data-reference="page" aria-label="Seite: Freigabe" href="/app/spaces/Space1?item=Item01"');
  });

  test("a heading keeps its author's text, ID and contents entry when it links a heading in another note", () => {
    const markdown = ":::toc\n:::\n\n## [Restore](note://DEF456#restore)";
    const withTitles = renderNotebookBook({
      markdown,
      notebookId: "ABC123",
      noteId: "SELF01",
      locale: "en",
      references: { notes: new Map([["DEF456", "Runbook"]]) },
    });
    const withoutTitles = renderNotebookBook({ markdown, notebookId: "ABC123", noteId: "SELF01", locale: "en" });
    expect(withTitles.headings).toEqual([{ id: "heading-restore", depth: 2, text: "Restore", line: 4 }]);
    expect(withoutTitles.headings).toEqual(withTitles.headings);
    expect(withTitles.html).not.toContain("Runbook");
    expect(withTitles.html).toContain('<a class="k2b-text-link" href="#heading-restore">Restore</a>');
    expect(withTitles.html).toContain(
      '<h2 id="heading-restore"><a class="k2b-reference" data-reference="heading" aria-label="Heading: Restore"',
    );
  });

  test("math in a reference's text names it by its source and stays out of the attribute", () => {
    const { html } = render("[Energy $E=mc^2$ &copy;](note://DEF456)");
    expect(html).toContain('aria-label="Note: Energy E=mc^2 ©"');
    expect(html.match(/<span class="katex">/g)).toHaveLength(1);
    expect(html).not.toMatch(/aria-label="[^"]*</);
  });

  test("a link around an image is the image, named by its text", () => {
    const { html } = render("[![Plan](https://example.test/plan.png)](note://DEF456)", "de");
    expect(html).toContain(
      '<a href="/app/notebooks/ABC123/notes/DEF456?mode=book"><img class="notebook-book-image" src="https://example.test/plan.png" alt="Plan" loading="lazy" /></a>',
    );
    expect(html).not.toContain("k2b-reference");
  });

  test("inline decorations and all existing math forms render without a DOM", () => {
    const { html } = render("==marked== H~2~O x^2^ $x^2$ \\(x+1\\)\n\n$$\\frac{1}{2}$$\n\n\\[x^2\\]\n\n```math\n\\sqrt{2}\n```");
    expect(html).toContain("<mark>marked</mark>");
    expect(html).toContain("<sub>2</sub>");
    expect(html).toContain("<sup>2</sup>");
    expect(html.match(/class="notebook-book-math"/g)?.length).toBe(5);
    expect(html).toContain('class="katex"');
    expect(html).not.toContain("NOTEBOOKBOOKSLOT");
  });

  test("print math leaves out the MathML the PDF renderer removes, while the reader keeps it", () => {
    const source = "$x^2$\n\n$$\\frac{1}{2}$$";
    const reader = render(source).html;
    const print = renderNotebookBook({ markdown: source, notebookId: "ABC123", locale: "en", print: true }).html;
    expect(reader.match(/<math/g)?.length).toBe(2);
    expect(print).not.toContain("<math");
    expect(print).not.toContain("katex-mathml");
    expect(print.match(/class="katex-html"/g)?.length).toBe(2);
  });

  test("script fences stay inert, highlighted source and do not produce executable carriers", () => {
    const { html, headings } = render("```script\nfetch('/secret');\n# Hidden\n:::query\nsource: notes\n:::\n```");
    expect(html).toContain("language-script");
    expect(html).toContain("fetch");
    expect(html).not.toContain("data-script");
    expect(html).not.toContain("notebook-book-query");
    expect(headings).toEqual([]);
  });

  test("Mermaid has escaped readable source with no script execution", () => {
    const { html } = render("```mermaid\nflowchart TD\n A[<script>alert(1)</script>]-->B\n```");
    expect(html).toContain("notebook-book-mermaid");
    expect(html).toContain("flowchart TD");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("display:none");
  });

  test("raw HTML and dangerous URLs cannot create executable DOM", () => {
    const md =
      '<img src=x onerror="alert(1)">\n\n<script>alert(1)</script>\n\n[evil](javascript:alert) [evil](//evil.test) ![evil](data:image/svg+xml;base64,xxx)\n\n[evil](java&#x73;cript:alert) [evil](\\\\evil.test)';
    const { html } = render(md);
    expect(html).not.toMatch(/<(?:script|iframe)\b/i);
    expect(html).not.toMatch(/<(?:img|a)\b[^>]*(?:onerror|javascript:|data:|href="\/\/)/i);
    expect(html).toContain("&lt;script&gt;");
  });

  test("text after an inline pre, code, kbd or script tag cannot add markup", () => {
    for (const tag of ["pre", "code", "kbd", "script"]) {
      const { html } = render(`x <${tag}> <div/class="fixed inset-0">cover -> &amp;\n\n<h1/id="heading-x">next`);
      expect(html).toContain(`&lt;${tag}&gt; &lt;div/class="fixed inset-0"&gt;cover -&gt; &amp;`);
      expect(html).toContain('&lt;h1/id="heading-x"&gt;next');
      expect(html.replace(/<\/?p>/g, "")).not.toContain("<");
    }
  });

  test("numeric character references stay text and cannot rebuild markup or URL schemes", () => {
    const { html } = render("&#60;script&#62;alert(1)&#60;/script&#62; &#x3c;img src=x onerror=alert(1)&#x3e; <&#106;avascript:alert(1)>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toMatch(/<(?:script|img|a)\b/i);
  });

  test("authored markers cannot replace generated output", () => {
    const { html } = render("NOTEBOOKBOOKSLOTMATH0END\n\n$x$");
    expect(html).toContain("NOTEBOOKBOOKSLOTMATH0END");
    expect(html.match(/class="katex"/g)?.length).toBe(1);
  });

  test("task checkboxes are always disabled in Book", () => {
    const { html } = render("- [x] Done\n- [ ] Todo");
    expect(html.match(/disabled/g)?.length).toBe(2);
    expect(html.match(/checked/g)?.length).toBe(1);
  });

  test("renderer catalog has complete German localization", () => {
    expect(bookRendererMessages.check()).toEqual([]);
  });

  test("TOC labels handle entities and math without leaking generated markers", () => {
    const md = ":::toc\n:::\n\n## A & B $x$";
    const first = render(md);
    expect(first.headings[0]?.text).toBe("A & B x");
    expect(first.html).not.toContain("NOTEBOOKBOOKSLOT");
    expect(first.html).not.toContain("&amp;amp;");
    expect(render(md)).toEqual(first);
  });

  test("multiple TOCs target unique rendered headings across nested Markdown", () => {
    const markdown = [
      ":::toc",
      ":::",
      "",
      "# Same",
      "",
      "> ## Same",
      "",
      ":::info",
      "### Same",
      ":::",
      "",
      "Same",
      "----",
      "",
      ":::toc",
      "min-depth: 2",
      "max-depth: 3",
      ":::",
      "",
      "```md",
      "# Hidden",
      "```",
    ].join("\n");
    const document = render(markdown);
    expect(document.headings.map((heading) => heading.depth)).toEqual([1, 2, 3, 2]);
    expect(new Set(document.headings.map((heading) => heading.id)).size).toBe(4);
    const first = document.blocks[0]!.html;
    const second = document.blocks[1]!.html;
    for (const heading of document.headings) {
      expect(document.html.split(`id="${heading.id}"`)).toHaveLength(2);
      expect(first).toContain(`href="#${heading.id}"`);
      if (heading.depth > 1) expect(second).toContain(`href="#${heading.id}"`);
      else expect(second).not.toContain(`href="#${heading.id}"`);
    }
    expect(first).not.toContain("Hidden");
    expect(render(markdown)).toEqual(document);
  });

  test("directive boundaries agree with the parser instead of trimming arbitrary whitespace", () => {
    for (const kind of ["query", "toc", "data", "info"]) {
      expect(render(`\u00a0:::${kind}\n:::`).html).not.toContain("notebook-book-diagnostic");
      for (const indent of ["    ", "\t", "\u00a0"]) {
        const document = render(`:::${kind}\n${kind === "query" ? "source: notes" : "text: value"}\n${indent}:::`);
        expect(document.html).toContain("notebook-book-diagnostic");
      }
    }
  });

  test("math cannot opt into trusted HTML or URL commands", () => {
    const { html } = render("$\\href{javascript:alert(1)}{click}$ $\\htmlClass{evil}{text}$");
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('class="evil"');
  });

  test("named blocks with repeated handles do not create duplicate anchor IDs", () => {
    const { html } = render("@part\n## First\n\n@part\n## Second");
    expect(html).toContain('id="block-part"');
    expect(html).toContain('id="block-part-2"');
  });
});

describe("Notebook Book display ligatures", () => {
  const ligature = (source: string, symbol: string) => `<span class="notebook-ligature" title="${source}">${symbol}</span>`;

  test("prose, headings, notices and table cells show symbols with the typed characters as title", () => {
    const { html, headings } = render("# Flow -> done\n\na <-> b (c) 2026\n\n:::note\nx != y\n:::\n\n| a >= b |\n| --- |\n| 1 -- 2 |");
    expect(html).toContain(`<h1 id="heading-flow-done">Flow ${ligature("-&gt;", "→")} done</h1>`);
    expect(html).toContain(`a ${ligature("&lt;-&gt;", "↔")} b ${ligature("(c)", "©")} 2026`);
    expect(html).toContain(`x ${ligature("!=", "≠")} y`);
    expect(html).toContain(`a ${ligature("&gt;=", "≥")} b`);
    expect(html).toContain(`1 ${ligature("--", "–")} 2`);
    expect(headings).toEqual([{ id: "heading-flow-done", depth: 1, text: "Flow -> done", line: 1 }]);
  });

  test("code, math, links, HTML, front matter and notebook blocks stay literal", () => {
    const markdown = [
      "---",
      "title: a -> b",
      "---",
      "",
      "Inline `a -> b` and $x -> y$ and [a -> b](https://x.test/a->b) and <https://x.test/c->d> and https://x.test/e->f",
      "",
      "<!-- a -> b -->",
      "",
      "<div>a -> b</div>",
      "",
      "```",
      "a -> b",
      "```",
      "",
      "    indented -> code",
      "",
      "```mermaid",
      "graph LR; A --> B",
      "```",
      "",
      "$$",
      "x <= y",
      "$$",
      "",
      ":::data",
      "range: 1 -> 2",
      ":::",
      "",
      "An escaped a \\-> b and a lone --> arrow.",
    ].join("\n");
    expect(render(markdown).html).not.toContain("notebook-ligature");
  });

  test("other applications' shared Markdown output is unchanged", () => {
    expect(markdown.renderSync("a -> b (c) 2026 != x")).toBe("<p>a -&gt; b (c) 2026 != x</p>\n");
  });
});

const chartMarkdown = `:::chart
type: bar
title: Sales
columns: [Month, Revenue]
rows:
  - [Jan, 12]
  - [Feb, 18]
x: Month
y: Revenue
:::`;

test("document diagnostics reuse parsed blocks in query, toc, chart order", () => {
  const { diagnostics } = renderNotebookBook({
    markdown: ":::chart\ntype: stat\ntitle: Value\n:::\n\n:::toc\nmax-depth: 9\n:::\n\n:::query\nsource: secrets\n:::",
    notebookId: "book01",
    locale: "en",
  });
  expect(diagnostics).toEqual([
    { code: "invalid-type", line: 11, path: "query.source" },
    { code: "invalid-type", line: 7, path: "toc.max-depth" },
    { code: "missing-key", line: 1, path: "chart.value" },
  ]);
});

test("charts survive sanitizing in the document and per-line editor preview", () => {
  const result = renderNotebookBook({ markdown: chartMarkdown, notebookId: "book01", locale: "en" });
  expect(result.html).toContain('<figure class="notebook-book-chart" data-kind="bar" data-chart="');
  expect(result.html).toContain("<svg");
  expect(result.html).toContain("<title>Jan · Revenue: 12</title>");
  expect(result.html).not.toContain("NOTEBOOKBOOKSLOT");
  expect(result.blocks).toHaveLength(1);
  expect(result.blocks[0]?.line).toBe(1);
  expect(result.blocks[0]?.html).toContain("<svg");
});

test("authored chart column labels stay escaped inside trusted SVG and print tables", () => {
  const markdown = chartMarkdown.replaceAll("Revenue", "<img src=x onerror=alert(1)>");
  const { html } = renderNotebookBook({ markdown, notebookId: "book01", locale: "en", print: true });
  expect(html).toContain("<svg");
  expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  expect(html).not.toContain("<img");
});

test("invalid charts show a localized diagnostic and the original source", () => {
  const markdown = chartMarkdown.replace("y: Revenue", "y: Kosen");
  const { html, blocks } = renderNotebookBook({ markdown, notebookId: "book01", locale: "en" });
  expect(html).toContain('class="notebook-book-diagnostic"');
  expect(html).toContain("Unknown column Kosen.");
  expect(html).toContain(":::chart");
  expect(html).not.toContain("<svg");
  expect(blocks[0]?.html).toContain("Unknown column Kosen.");
});

test("print adds a data table after the chart figure", () => {
  const { html } = renderNotebookBook({ markdown: chartMarkdown, notebookId: "book01", locale: "en", print: true });
  expect(html).toContain('</figure><div class="md-table-wrap"><table class="md-table">');
  expect(html).toContain('<th scope="col">Revenue</th>');
  expect(html).toContain('<span class="md-align-right">12</span>');
});

test("version source previews still draw charts from their own text", () => {
  const { html } = renderNotebookBook({ markdown: chartMarkdown, notebookId: "book01", locale: "en", querySource: true });
  expect(html).toContain("<svg");
  expect(html).not.toContain(":::chart");
});

test("Book and editor preserve chart payloads; print keeps only the drawing and shared data table", () => {
  const parsed = parseNotebookChartBlocks(chartMarkdown, notebookChartOptions).blocks[0]!.input;
  const figure = renderNotebookChartFigure(parsed, "de")!;
  const book = renderNotebookBook({ markdown: chartMarkdown, notebookId: "book01", locale: "de" });
  expect(book.html).toContain(figure);
  expect(book.blocks[0]!.html).toBe(figure);
  expect(figure).toContain('data-chart="');
  expect(figure).toContain('<div class="notebook-book-chart__actions"></div>');
  const print = renderNotebookBook({ markdown: chartMarkdown, notebookId: "book01", locale: "de", print: true });
  expect(print.html).not.toContain('data-chart="');
  expect(print.html).not.toContain("notebook-book-chart__actions");
  expect(print.html).toContain("<svg");
  expect(print.html).toContain(notebookChartTableHtml(cloudAiChartTable(parsed, "de")));
  expect(print.html).toContain(">Jan</span>");
  expect(print.html).toContain(">12</span>");
});

describe("typed PDF omissions", () => {
  test("malformed data uses its handle or localized opener line without changing diagnostics", () => {
    expect(render("@profile\n:::data\nowner: [nested]\n:::").omissions).toEqual([
      { code: "invalid_block", kind: "data", label: "@profile" },
    ]);
    for (const locale of ["en", "de"]) {
      const document = render("\n:::data\nmissing colon\n:::", locale);
      expect(document.omissions).toEqual([{ code: "invalid_block", kind: "data", label: locale === "de" ? "Zeile 2" : "Line 2" }]);
      expect(document.diagnostics).toEqual([]);
    }
  });

  test("unavailable queries report missing results and result diagnostics", () => {
    for (const queryResults of [
      undefined,
      new Map([[1, { ...result, diagnostics: [{ code: "unavailable" as const, line: 1, path: "source" }] }]]),
    ]) {
      expect(render(":::query\nsource: notes\n:::", "en", queryResults).omissions).toEqual([
        { code: "not_rendered", kind: "query", label: "Line 1" },
      ]);
    }
  });

  test("chart drawing failure reports one omission after a successful parse", () => {
    // Parsing already rejects known drawing failures. Exercise a later renderer failure separately.
    const markdown = ":::chart\ntype: bar\ntitle: Sales\ncolumns: [Month, Revenue]\nrows:\n  - [Jan, 12]\nx: Month\ny: Revenue\n:::";
    expect(parseNotebookChartBlocks(markdown, notebookChartOptions).blocks).toHaveLength(1);
    const figure = spyOn(chartBlocks, "renderNotebookChartFigure").mockReturnValue(null);
    try {
      const document = render(markdown);
      expect(document.omissions).toEqual([{ code: "invalid_block", kind: "chart", label: "Line 1" }]);
      expect(document.html).toContain("These values cannot be drawn as this chart.");
    } finally {
      figure.mockRestore();
    }
  });

  test("one block omission per in-place diagnostic in both locales and print modes", () => {
    // An unclosed block consumes the rest of a note, so vary the final unclosed kind.
    const closed = [
      ":::toc\nmax-depth: 42\n:::",
      ":::query\nsource: nowhere\n:::",
      "@bad\n:::data\nmissing colon\n:::",
      ":::chart\ntype: nope\n:::",
    ];
    for (const locale of ["en", "de"]) {
      for (const print of [false, true]) {
        for (const unclosed of ["query", "toc", "data", "chart", "info"] as const) {
          const markdown = [...closed, `:::${unclosed}\nmissing close`].join("\n\n");
          const document = renderNotebookBook({ markdown, locale, notebookId: "ABC123", print });
          const blocks = document.omissions.filter(({ kind }) => ["query", "toc", "data", "chart", "callout"].includes(kind));
          expect(blocks.map(({ code, kind }) => [code, kind])).toEqual([
            ["invalid_block", "toc"],
            ["invalid_block", "query"],
            ["invalid_block", "data"],
            ["invalid_block", "chart"],
            ["invalid_block", unclosed === "info" ? "callout" : unclosed],
          ]);
          expect(document.html.match(/class="notebook-book-diagnostic"/g)?.length).toBe(blocks.length);
          expect(blocks[2]?.label).toBe("@bad");
          expect(blocks.at(-1)?.label).toBe(`${locale === "de" ? "Zeile" : "Line"} 18`);
        }
      }
    }
  });

  test("print reports images and Mermaid in order, using safe labels, once per rendered slot", () => {
    const markdown = [
      ":::info\n![**Map**](attach://ABC123) ![](attach://DEF456 =80x40)\n:::",
      "# ![](https://user:pw@example.test/path.png?query=secret#fragment)",
      "```mermaid\n\n graph TD\nA-->B\n```",
      "![](not-a-url) ![](https://[bad) ![](attach://MISSING)",
    ].join("\n\n");
    const input = {
      markdown,
      notebookId: "ABC123",
      locale: "en",
      references: { attachments: new Map([["DEF456", { filename: "Floor plan.png", sizeBytes: 100 }]]) },
    };
    const document = renderNotebookBook({ ...input, print: true });
    expect(document.omissions).toEqual([{ code: "not_rendered", kind: "diagram", label: "graph TD" }]);
    expect(document.images).toHaveLength(6);
    expect(document.images.map((image) => image.omissionIndex)).toEqual([0, 0, 0, 1, 1, 1]);
    expect(document.images.map((image) => image.alt)).toEqual(["Map", "", "", "", "", ""]);
    expect(document.html).not.toContain("OMISSION");
    expect(renderNotebookBook(input).omissions).toEqual([]);
  });

  test("math and table formula errors follow rendered cell order, with source labels", () => {
    const document = render('$\\frac{$\n\n| A | B | C |\n| --- | --- | --- |\n| =1/0 | $\\sqrt{$ | =NOPE("<&>") |');
    expect(document.omissions).toEqual([
      { code: "invalid_block", kind: "math", label: "\\frac{" },
      { code: "invalid_block", kind: "formula", label: "=1/0" },
      { code: "invalid_block", kind: "math", label: "\\sqrt{" },
      { code: "invalid_block", kind: "formula", label: '=NOPE("<&>")' },
    ]);
    expect(document.html).toContain('class="katex-error"');
    expect(document.html.match(/md-formula-error/g)).toHaveLength(2);
  });

  test("KaTeX catch fallback reports invalid math", () => {
    const math = spyOn(katex, "renderToString").mockImplementation(() => {
      throw new Error("render failed");
    });
    try {
      expect(render("$x$").omissions).toEqual([{ code: "invalid_block", kind: "math", label: "x" }]);
    } finally {
      math.mockRestore();
    }
  });

  test("clean notes, empty or truncated queries and source previews omit nothing", () => {
    expect(render("# Guide\n\nText $x^2$ and a [link](note://DEF456).\n\n| A |\n| --- |\n| =1+2 |").omissions).toEqual([]);
    const markdown = ":::query\nsource: notes\n:::";
    for (const queryResult of [result, { ...result, items: [], total: 0, truncated: false }]) {
      expect(render(markdown, "en", new Map([[1, queryResult]])).omissions).toEqual([]);
    }
    expect(renderNotebookBook({ markdown, notebookId: "ABC123", locale: "en", querySource: true }).omissions).toEqual([]);
    // Invalid math in alt text is only a label; its KaTeX output never reaches the document.
    expect(
      renderNotebookBook({ markdown: "![ $\\frac{$ ](attach://ABC123)", notebookId: "ABC123", locale: "en", print: true }).omissions,
    ).toEqual([]);
  });
});

test("print resolves safe Cloud links after rendering without changing browser links or reference styling", () => {
  const markdown = [
    "[File](attach://PDF001) [Note](note://DEF456#r%C3%A9sum%C3%A9)",
    "[Version](/api/notebooks/ABC123/attachments/PDF001/content?v=9&download=1)",
    "[Escaped](/path?x=%22%3E&y=%26) [Web](https://example.org/path?q=a%2Fb#h)",
    "[Bad](javascript:alert) [Protocol](//evil.test/path) [Slash](/%5Cevil.test)",
    "[Own](#heading-guide) [Mail](mailto:reader@example.org)",
    "# Guide",
    "#Team/News",
    "| Link |\n| --- |\n| [Table](note://DEF456) |",
  ].join("\n\n");
  const input = { markdown, notebookId: 'book/&"ä', locale: "en", publicOrigin: "https://public.example.test:8443" };
  const browser = renderNotebookBook(input).html;
  const print = renderNotebookBook({ ...input, print: true }).html;
  const notebookPath = "/app/notebooks/book%2F%26%22%C3%A4";
  expect(browser).toContain(`href="${notebookPath}/notes/DEF456?mode=book#heading-resume"`);
  expect(browser).not.toContain(input.publicOrigin);
  expect(print).toContain(`href="${input.publicOrigin}${notebookPath}/notes/DEF456?mode=book#heading-resume"`);
  expect(print).toContain(`href="${input.publicOrigin}${notebookPath}/tags/team%2Fnews?mode=book"`);
  expect(print).toContain('href="https://public.example.test:8443/api/notebooks/ABC123/attachments/PDF001/content?v=9&amp;download=1"');
  expect(print).toContain('href="https://public.example.test:8443/path?x=%22%3E&amp;y=%26"');
  expect(print).toContain('href="https://example.org/path?q=a%2Fb#h"');
  expect(print).toContain('href="#heading-guide"');
  expect(print).toContain('href="mailto:reader@example.org"');
  expect(print).not.toContain('href="javascript:');
  expect(print).not.toContain('href="//');
  expect(print).not.toContain('href="https://evil.test');
  expect(print).toContain('data-reference="heading"');
  expect(print).toContain('data-reference="file"');
  expect(print.match(/href="https:\/\/public.example.test:8443[^"]*notes\/DEF456/g)).toHaveLength(2);
});

test("the properties with a value stand under the title, in the reader's language, and the block itself never shows", () => {
  const properties = [
    { key: "price", name: "Price <b>", kind: "euro" as const },
    { key: "due", name: "Due", kind: "date" as const },
  ];
  const text = "@_properties\n:::data\nprice: 1234.5\nold: gone\n:::\n";
  const draw = (markdown: string, given?: typeof properties) =>
    renderNotebookBook({ markdown, notebookId: "book01", noteId: "note01", locale: "de", properties: given }).html;
  const html = draw(`${text}# Market\n\nText\n`, properties);
  expect(html).toMatch(/^\s*<h1[^>]*>[\s\S]*?<\/h1><div class="md-data-block">/);
  expect(html).toContain("1.234,50");
  expect(html).not.toMatch(/_properties|:::|<b>|Due|gone/);
  // Without a title they stand above the text; without the notebook's properties nothing tells of them.
  expect(draw(`${text}Text\n`, properties)).toMatch(/^\s*<div class="md-data-block">/);
  expect(draw(`${text}# Market\n`)).not.toMatch(/md-data|1234/);
});
