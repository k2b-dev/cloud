import { describe, expect, test } from "bun:test";
import { Marked, type Tokens } from "marked";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import {
  markdownFileType,
  markdownLinkReference,
  markdownReferenceIcon,
  markdownReferenceTypeLabel,
  markStandaloneLinks,
  renderMarkdownLink,
} from "./markdown-links";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });

const { renderSafeMarkdown } = await import("./MarkdownView");

const ARROW = '<i class="k2b-text-link__external ti ti-arrow-up-right" aria-hidden="true"></i>';

describe("Markdown link kinds", () => {
  test("a relative URL is a reference: a heading, a page, or a file by its extension", () => {
    expect(markdownLinkReference("#setup")).toEqual({ kind: "heading" });
    expect(markdownLinkReference("/app/spaces/Board1?item=Item01")).toEqual({ kind: "page" });
    expect(markdownLinkReference("docs/next")).toEqual({ kind: "page" });
    expect(markdownLinkReference("/files/Brand%20Guide.pdf?v=2#page=3")).toEqual({ kind: "file", fileName: "Brand Guide.pdf" });
    // A number after the last dot is no extension.
    expect(markdownLinkReference("/releases/2.0")).toEqual({ kind: "page" });
    for (const href of [
      "https://example.com/a.pdf",
      "//example.com",
      "/\\example.com/a.pdf",
      "\\\\example.com",
      "/\t/example.com",
      "mailto:ada@example.test",
      "tel:+4930",
      "note://Abc123",
    ]) {
      expect(markdownLinkReference(href)).toBeNull();
    }
  });

  test("a file's type and icon come from its extension", () => {
    expect(["a.PDF", "b.png", "c.afdesign", "d.psd", "e.fig", "f.zip", "g"].map(markdownFileType)).toEqual([
      "pdf",
      "image",
      "design",
      "design",
      "design",
      "file",
      "file",
    ]);
    expect(markdownReferenceIcon("pdf")).toBe("ti-file-type-pdf");
    expect(markdownReferenceIcon("design")).toBe("ti-vector-bezier-2");
    expect(markdownReferenceIcon("task")).toBe("ti-circle-check");
    // Any other file keeps the glyph of its file family, without the colour.
    expect(markdownReferenceIcon("file", "data.zip")).toBe("ti-file-zip");
  });

  test("type names follow the reader's language", () => {
    const types = ["pdf", "image", "design", "file", "note", "heading", "task", "page"] as const;
    expect(types.map((type) => markdownReferenceTypeLabel(type, "en"))).toEqual([
      "PDF",
      "Image",
      "Design file",
      "File",
      "Note",
      "Heading",
      "Task",
      "Page",
    ]);
    expect(types.map((type) => markdownReferenceTypeLabel(type, "de-DE"))).toEqual([
      "PDF",
      "Bild",
      "Designdatei",
      "Datei",
      "Notiz",
      "Überschrift",
      "Aufgabe",
      "Seite",
    ]);
  });
});

describe("renderMarkdownLink", () => {
  test("a web link names its host after its words, on screen and in its accessible name, so its words cannot pass as a Cloud action", () => {
    expect(renderMarkdownLink({ href: "https://evil.example/login", html: "Rechnung öffnen" })).toBe(
      `<a href="https://evil.example/login" class="k2b-text-link" data-link="web" aria-label="Rechnung öffnen (evil.example)">Rechnung öffnen<span class="k2b-text-link__host" aria-hidden="true">evil.example</span>${ARROW}</a>`,
    );
    // the host as the browser reads it: a port stays, a name in another script shows its punycode, the user part goes
    expect(renderMarkdownLink({ href: "https://user@bank.example:8443/x", html: "Bank" })).toContain(
      '<span class="k2b-text-link__host" aria-hidden="true">bank.example:8443</span>',
    );
    expect(renderMarkdownLink({ href: "https://bаnk.example/", html: "Bank" })).toContain("xn--");
    // words that are the address itself say the host already
    expect(renderMarkdownLink({ href: "https://example.org", html: "https://example.org" })).not.toContain("k2b-text-link__host");
    // an address a browser resolves to another host names it too
    expect(renderMarkdownLink({ href: "//evil.example/login", html: "Rechnung" })).toContain('aria-label="Rechnung (evil.example)"');
    expect(renderMarkdownLink({ href: "/\\evil.example/login", html: "Rechnung" })).toContain('aria-label="Rechnung (evil.example)"');
    // a Cloud path and a mail link stay as they are
    expect(renderMarkdownLink({ href: "/apps/mail", html: "Mail" })).not.toContain("k2b-text-link__host");
    expect(renderMarkdownLink({ href: "mailto:ada@example.test", html: "Ada" })).not.toContain("aria-label");
  });

  test("a web link is prose text with its host and an arrow; a mail link has neither", () => {
    expect(renderMarkdownLink({ href: "https://example.com", html: "Site" })).toBe(
      `<a href="https://example.com" class="k2b-text-link" data-link="web" aria-label="Site (example.com)">Site<span class="k2b-text-link__host" aria-hidden="true">example.com</span>${ARROW}</a>`,
    );
    expect(renderMarkdownLink({ href: "mailto:ada@example.test", html: "Ada", target: "_blank" })).toBe(
      '<a href="mailto:ada@example.test" class="k2b-text-link" data-link="mail" target="_blank" rel="noopener noreferrer">Ada</a>',
    );
    expect(renderMarkdownLink({ href: "https://example.com", html: "Site", rel: "noopener noreferrer" })).toContain(
      'data-link="web" aria-label="Site (example.com)" rel="noopener noreferrer">',
    );
  });

  test("a reference is a pill whose accessible name starts with its type", () => {
    expect(renderMarkdownLink({ href: "/f/1", html: "Markenrichtlinien-2026.pdf", reference: { kind: "file" }, locale: "de" })).toBe(
      '<a href="/f/1" class="k2b-reference" data-reference="pdf" aria-label="PDF: Markenrichtlinien-2026.pdf"><i class="k2b-reference__icon ti ti-file-type-pdf" aria-hidden="true"></i>Markenrichtlinien-2026.pdf</a>',
    );
  });

  test("a heading in another document names that document first", () => {
    expect(
      renderMarkdownLink({
        href: "/n/2#accent",
        html: "<em>Akzentfarbe</em>",
        reference: { kind: "heading", document: "Farbsystem" },
        locale: "de",
      }),
    ).toBe(
      '<a href="/n/2#accent" class="k2b-reference" data-reference="heading" aria-label="Überschrift: Farbsystem › Akzentfarbe"><i class="k2b-reference__icon ti ti-hash" aria-hidden="true"></i><span class="k2b-reference__document">Farbsystem ›</span> <em>Akzentfarbe</em></a>',
    );
  });

  test("a file shows its size only when it stands alone on its line", () => {
    const reference = { kind: "file" as const, fileName: "logo.png", size: "860 kB" };
    const inline = renderMarkdownLink({ href: "/f/2", html: "Logo", reference });
    const alone = renderMarkdownLink({ href: "/f/2", html: "Logo", reference, standalone: true });
    expect(inline).not.toContain("860 kB");
    expect(inline).toContain('data-reference="image" aria-label="Image: Logo"');
    expect(alone).toContain('aria-label="Image: Logo, 860 kB"');
    expect(alone).toContain('Logo<span class="k2b-reference__size">860 kB</span></a>');
    // Only files have a size.
    expect(renderMarkdownLink({ href: "/n/1", html: "N", reference: { kind: "note", size: "1 kB" }, standalone: true })).not.toContain(
      "1 kB",
    );
  });

  test("names and titles are escaped attribute values", () => {
    const html = renderMarkdownLink({
      href: '/a"b',
      html: "x&amp;&quot;y",
      title: '"t"',
      reference: { kind: "heading", document: '<b>"Doc"</b>' },
    });
    expect(html).toContain('href="/a&quot;b"');
    expect(html).toContain('aria-label="Heading: &lt;b&gt;&quot;Doc&quot;&lt;/b&gt; › x&amp;&quot;y"');
    expect(html).toContain('title="&quot;t&quot;"');
    expect(html).toContain('<span class="k2b-reference__document">&lt;b&gt;&quot;Doc&quot;&lt;/b&gt; ›</span>');
  });

  test("character references in the link text reach the accessible name once", () => {
    expect(renderMarkdownLink({ href: "/n/1", html: "&copy; 2026 &amp; &#x2192; R&D", reference: { kind: "page" } })).toContain(
      'aria-label="Page: &copy; 2026 &amp; &#x2192; R&amp;D"',
    );
  });

  test("the accessible name drops tags, escapes an unclosed bracket, and stays linear on a label full of <", () => {
    const name = (html: string) =>
      renderMarkdownLink({ href: "/n/1", html, reference: { kind: "page" } }).match(/aria-label="([^"]*)"/)?.[1];
    expect(name("<em>a</em> < b <<c> d")).toBe("Page: a  d");
    expect(name("x <script")).toBe("Page: x &lt;script");
    const started = performance.now();
    expect(name("<".repeat(100_000))).toBe(`Page: ${"&lt;".repeat(100_000)}`);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  test("a link around an image is the image: a plain anchor that the image's text names", () => {
    const image = '<img src="logo.png" alt="Home">';
    expect(renderMarkdownLink({ href: "/app", html: image, reference: { kind: "page" }, locale: "de" })).toBe(
      `<a href="/app">${image}</a>`,
    );
    expect(renderMarkdownLink({ href: "https://example.com", html: image, target: "_blank" })).toBe(
      `<a href="https://example.com" target="_blank" rel="noopener noreferrer">${image}</a>`,
    );
  });
});

describe("markStandaloneLinks", () => {
  const standalone = (source: string) => {
    const marked = new Marked({ gfm: true, breaks: true });
    const links = new WeakSet<Tokens.Link>();
    const found: string[] = [];
    const tokens = marked.lexer(source);
    marked.walkTokens(tokens, (token) => markStandaloneLinks(token, links));
    marked.walkTokens(tokens, (token) => {
      if (token.type === "link") found.push(`${token.text}:${links.has(token as Tokens.Link)}`);
    });
    return found;
  };

  test("a link alone on a paragraph or list line stands alone; one in a sentence does not", () => {
    expect(standalone("[a](/a)\n[b](/b)  \nsee [c](/c)\n\n- [d](/d)\n- more [e](/e)")).toEqual([
      "a:true",
      "b:true",
      "c:false",
      "d:true",
      "e:false",
    ]);
    expect(standalone("[a](/a) [b](/b)")).toEqual(["a:false", "b:false"]);
  });
});

describe("renderSafeMarkdown links", () => {
  test("references, web and mail links render with their kind, in the render locale", () => {
    const html = renderSafeMarkdown(
      "[Plan.pdf](/files/Plan.pdf), [Board](/app/board), [Top](#top), [Site](https://example.com), ada@example.test",
      {
        locale: "de",
      },
    );
    expect(html).toContain('data-reference="pdf" aria-label="PDF: Plan.pdf"');
    expect(html).toContain('data-reference="page" aria-label="Seite: Board"');
    expect(html).toContain('data-reference="heading" aria-label="Überschrift: Top"');
    expect(html).toContain(
      `<a href="https://example.com" class="k2b-text-link" data-link="web" aria-label="Site (example.com)">Site<span class="k2b-text-link__host" aria-hidden="true">example.com</span>${ARROW}</a>`,
    );
    expect(html).toContain('<a href="mailto:ada@example.test" class="k2b-text-link" data-link="mail">ada@example.test</a>');
  });

  test("an image link keeps the image's name and no pill; entities are read once", () => {
    expect(renderSafeMarkdown("[![Home](logo.png)](/app)")).toBe('<p><a href="/app"><img src="logo.png" alt="Home"></a></p>\n');
    expect(renderSafeMarkdown("[&copy; 2026](/app/x)")).toContain('aria-label="Page: &copy; 2026"');
  });

  test("unsafe and disallowed links stay text", () => {
    const html = renderSafeMarkdown("[x](javascript:alert(1)) [y](/relative)", { linkProtocols: ["mailto:"] });
    expect(html).not.toContain("<a ");
  });
});
