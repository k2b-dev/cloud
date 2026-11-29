import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

const root = mkdtempSync(join(tmpdir(), "kit-markdown-policy-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { renderSafeMarkdown } = await import("./MarkdownView");

test("Markdown resource policy suppresses images and limits link navigation without changing defaults", () => {
  const source = "![Receipt](https://example.com/pixel) [FTP](ftp://example.com/file) [Web](https://example.com) <img src=x>";
  const ordinary = renderSafeMarkdown(source);
  expect(ordinary).toContain('<img src="https://example.com/pixel"');
  const isolated = renderSafeMarkdown(source, {
    allowImages: false,
    linkProtocols: ["https:", "http:", "mailto:"],
    linkTarget: "_blank",
  });
  expect(isolated).not.toContain("<img");
  expect(isolated).not.toContain('href="ftp:');
  expect(isolated).toContain("Receipt");
  expect(isolated).toContain('target="_blank" rel="noopener noreferrer"');
  expect(isolated).toContain("&lt;img");
});

// #4546: images of this site only, such as a task's attached file; any other source would tell a stranger's server
// who read the text, so it shows its words, as do the tricks that turn a path into another site
test("same-origin images load a path of this site only; any other source shows its words", () => {
  const html = (source: string) => renderSafeMarkdown(source, { imageSources: "same-origin" });
  expect(html('![Plan](/api/spaces/files/f1 "Grundriss")')).toContain('<img src="/api/spaces/files/f1" alt="Plan" title="Grundriss">');
  for (const source of [
    "https://example.com/pixel.png",
    "http://example.com/pixel.png",
    "//example.com/pixel.png",
    "/\\example.com/pixel.png",
    "/\t/example.com/pixel.png",
    "files/f1",
    "javascript:alert(1)",
    "data:image/png;base64,AAAA",
  ]) {
    const rendered = html(`![Pixel](${source})`);
    expect(rendered).not.toContain("<img");
    expect(rendered).toContain("Pixel");
  }
  // without the option every safe source loads, as before
  expect(renderSafeMarkdown("![Pixel](https://example.com/pixel.png)")).toContain("<img");
});

// an image keeps its box before it loads: the size the caller knows as width and height, else a mark for its box
test("imageSize gives an image its width and height, or marks it unsized; without it an image has neither", () => {
  const size = (src: string) =>
    src === "/plan" ? { width: 1600.4, height: 400 } : src === "/odd" ? { width: Number.NaN, height: 0 } : undefined;
  const html = (source: string) => renderSafeMarkdown(source, { imageSize: size });
  expect(html("![Plan](/plan)")).toContain('<img src="/plan" alt="Plan" width="1600" height="400">');
  for (const source of ["/odd", "/other"]) expect(html(`![X](${source})`)).toContain(`<img src="${source}" alt="X" data-unsized>`);
  const plain = renderSafeMarkdown("![Plan](/plan)");
  expect([plain.includes("width="), plain.includes("data-unsized")]).toEqual([false, false]);
});

test("text after an inline pre, code, kbd or script tag stays escaped", () => {
  for (const tag of ["pre", "code", "kbd", "script"]) {
    const html = renderSafeMarkdown(
      `x <${tag}> <svg/onload=alert(1)> <a/href=javascript:alert(1)>link &amp; "q"\n\n<img/src=x/onerror=alert(1)> next`,
    );
    expect(html).toContain(`&lt;${tag}&gt; &lt;svg/onload=alert(1)&gt; &lt;a/href=javascript:alert(1)&gt;link &amp; &quot;q&quot;`);
    expect(html).toContain("&lt;img/src=x/onerror=alert(1)&gt; next");
    expect(html.replace(/<\/?p>/g, "")).not.toContain("<");
  }

  const highlighted = renderSafeMarkdown("x <pre> @ada <svg/onload=alert(1)>", { inlineTokens: ["@ada"] });
  expect(highlighted).toContain('<span class="k2b-content-markdown__inline-token">@ada</span> &lt;svg/onload=alert(1)&gt;');
});

test("empty Markdown table headers are omitted while alignment and emphasis survive", () => {
  const html = renderSafeMarkdown("| | |\n| --- | ---: |\n| Tip | **12,30 €** |\n| Total | **135,30 €** |");
  expect(html).not.toContain("<thead>");
  expect(html).not.toContain("<th>");
  expect(html).toContain('class="k2b-content-markdown__table"');
  expect(html).toContain('<td align="right"><strong>12,30 €</strong>');
  expect(html.match(/<tr>/g)).toHaveLength(2);
});

test("partially filled Markdown headers remain semantic headers", () => {
  const html = renderSafeMarkdown("| Name | |\n| --- | ---: |\n| Item | 1 |");
  expect(html).toContain("<thead>");
  expect(html).toContain("<th>Name</th>");
});

test("numeric character references stay escaped text and cannot rebuild markup or URL schemes", () => {
  const html = renderSafeMarkdown(
    "&#60;script&#62;alert(1)&#60;/script&#62; &#x3c;img src=x onerror=alert(1)&#x3e; &#34;quoted&#34; <&#106;avascript:alert(1)> [x](&#106;avascript:alert(1))",
  );
  expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=alert(1)&gt; &quot;quoted&quot;");
  expect(html).not.toMatch(/<(?:script|img)\b/i);
  expect(html).not.toMatch(/href="\s*javascript:/i);
});

test("a link label cannot hold another link", () => {
  const html = renderSafeMarkdown("[outer [inner](https://inner.example) text](https://outer.example)");
  expect(html).not.toMatch(/<a\b[^>]*>(?:(?!<\/a>)[\s\S])*<a\b/);
  expect(html).toContain(
    '<a href="https://inner.example" class="k2b-text-link" data-link="web">inner<i class="k2b-text-link__external ti ti-arrow-up-right" aria-hidden="true"></i></a>',
  );
});
