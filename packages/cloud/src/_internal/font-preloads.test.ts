import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FONT_PRELOAD_LINKS, fontPreloadLinks } from "./font-preloads";

const presetPath = fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css"));
const preset = readFileSync(presetPath, "utf8");

const hrefsOf = (body: string) =>
  [...fontPreloadLinks(body).matchAll(/<link rel="preload" href="([^"]+)" as="font" type="font\/woff2" crossorigin>/g)].map(
    (match) => match[1]!,
  );
const BOLD = "<p>Ask in <strong>the workshop</strong> first</p>";

test("preloads the Latin Onest faces the preset declares for regular, medium, semibold and bold text", () => {
  const hrefs = hrefsOf(BOLD);
  expect(hrefs).toHaveLength(4);
  const faces = hrefs.map((href) => {
    const file = href.replace("/public/fonts/", "");
    // Core copies the preset's files to /public/fonts under the same names.
    expect(existsSync(resolve(dirname(presetPath), "fonts", file)), file).toBe(true);
    const rule = [...preset.matchAll(/@font-face\{([^}]*)\}/g)].map((match) => match[1]!).find((body) => body.includes(`./fonts/${file})`));
    expect(rule, file).toBeDefined();
    return {
      family: /font-family:([^;]+)/.exec(rule!)?.[1],
      style: /font-style:([^;]+)/.exec(rule!)?.[1],
      weight: /font-weight:([^;]+)/.exec(rule!)?.[1],
      // The Latin subset covers U+0000-00FF (ASCII, German umlauts and ß); minified as `U+??`.
      latin: /unicode-range:U\+(\?\?|0*0-0*ff),/i.test(rule!),
    };
  });
  expect(faces).toEqual(["400", "500", "600", "700"].map((weight) => ({ family: "Onest", style: "normal", weight, latin: true })));
});

test("asks for the bold face only where the server's text is bold", () => {
  for (const body of [BOLD, "<b>Total</b>", '<table><th class="md-cell">Weight</th></table>', '<strong class="name">Nora</strong>'])
    expect(fontPreloadLinks(body), body).toContain("onest-latin-700-normal-");
  for (const body of ["", "<p>Plain</p>", "<body><button>Save</button><thead></thead><br></body>", "&lt;strong&gt;"])
    expect(fontPreloadLinks(body), body).toBe(FONT_PRELOAD_LINKS);
});

test("asks for the mono face only where the server's text holds code", () => {
  for (const body of ["<p>Run <code>cld</code></p>", '<code class="cm-md-code">x</code>', "<pre>\n</pre>"])
    expect(hrefsOf(body), body).toEqual([...hrefsOf(""), expect.stringMatching(/\/geist-mono-latin-400-normal-[0-9a-f]+\.woff2$/)]);
  // The frame of every page holds the keys of the search.
  for (const body of ["&lt;code&gt; <codec></codec>", "<kbd>K</kbd>"]) expect(fontPreloadLinks(body), body).toBe(FONT_PRELOAD_LINKS);
});
