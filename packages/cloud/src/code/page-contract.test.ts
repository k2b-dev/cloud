import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { CODE_FRAME_CLIENT } from "./frame-client";
import {
  CODE_FRAME_CLIENT_HASH,
  CODE_FRAME_POLICY,
  CODE_FRAME_SANDBOX,
  CODE_FRAME_WRAPPER_POLICY,
  codeFrameDocument,
  codeFramePolicy,
  codeFrameWrapper,
  codePageTitle,
} from "./page-contract";

test("the title outside the frame is the page's own <title>, decoded and bounded, or null", () => {
  expect(codePageTitle("<title>Orders &amp; returns</title><h1>x</h1>")).toBe("Orders & returns");
  expect(codePageTitle('<TITLE lang="de">\n  Bestellungen\n  der Woche </TITLE>')).toBe("Bestellungen der Woche");
  expect(codePageTitle("<title>&lt;script&gt; &#228; &#xE4; &bogus;</title>")).toBe("<script> ä ä &bogus;");
  expect(codePageTitle("<title>   </title>")).toBeNull();
  expect(codePageTitle("<h1>No title</h1>")).toBeNull();
  expect([...codePageTitle(`<title>${"é".repeat(500)}</title>`)!]).toHaveLength(200);
});

test("the frame sits in a script-free wrapper whose policy lets no frame navigate, with the document escaped once more", () => {
  const document = codeFrameDocument({ body: '<p>"</iframe><script>x</script></p>', locale: "en", theme: "light" });
  const wrapper = codeFrameWrapper(document, 'Orders "A" <B>');
  expect(CODE_FRAME_WRAPPER_POLICY).toBe("frame-src 'none'");
  expect(wrapper).toContain(`<meta http-equiv="Content-Security-Policy" content="frame-src 'none'">`);
  expect(wrapper).toContain(
    `<iframe sandbox="${CODE_FRAME_SANDBOX}" referrerpolicy="no-referrer" title="Orders &quot;A&quot; &lt;B>" srcdoc="`,
  );
  // The only markup of the wrapper is its own: the page lives inside one attribute value.
  const outside = wrapper.replace(/ srcdoc="[^"]*"/, "");
  expect(outside).not.toContain("<script");
  expect(outside.match(/<iframe/g)).toHaveLength(1);
  const inner = /srcdoc="([^"]*)"/.exec(wrapper)![1]!.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&amp;", "&");
  expect(inner).toBe(document);
});

test("Cloud's head comes first: its policy holds before any byte of the page, which cannot lift it", () => {
  const document = codeFrameDocument({
    body: '<meta http-equiv="Content-Security-Policy" content="default-src *">',
    locale: "de",
    theme: "dark",
  });
  expect(
    document.startsWith('<!doctype html><html lang="de" data-theme="dark" style="color-scheme:dark"><head><meta charset="utf-8">'),
  ).toBe(true);
  expect(document.indexOf(CODE_FRAME_POLICY)).toBeLessThan(document.indexOf("default-src *"));
  // A locale is a language tag; anything else falls back instead of reaching the attribute.
  expect(codeFrameDocument({ body: "", locale: 'en"><script>', theme: "light" })).toContain('<html lang="en" data-theme="light"');
});

test("the frame has no network, no navigation of its own and no same-origin access", () => {
  const directives = new Map(CODE_FRAME_POLICY.split("; ").map((part) => [part.split(" ")[0], part.split(" ").slice(1).join(" ")]));
  expect(directives.get("default-src")).toBe("'none'");
  expect(directives.get("connect-src")).toBe("'none'");
  expect(directives.get("form-action")).toBe("'none'");
  expect(directives.get("frame-src")).toBe("'none'");
  expect(directives.get("base-uri")).toBe("'none'");
  // Peer connections do not go through fetch; this directive blocks them in every browser that enforces it.
  expect(directives.get("webrtc")).toBe("'block'");
  // No URL source anywhere: data, blob and the page itself only.
  expect(CODE_FRAME_POLICY).not.toMatch(/https?:|\*|'self'/);
  expect(CODE_FRAME_SANDBOX.split(" ").sort()).toEqual(["allow-forms", "allow-scripts"]);
});

test("with the kit, the frame may load exactly Cloud's kit path and typeface, nothing else of the origin", () => {
  const origin = "https://cloud.example";
  const kit = {
    origin,
    css: `${origin}/public/code-kit/kit-1.css`,
  };
  const policy = codeFramePolicy(origin);
  expect(policy).toContain(`script-src ${CODE_FRAME_CLIENT_HASH};`);
  expect(policy).toContain(`style-src 'unsafe-inline' ${origin}/public/code-kit/ ${origin}/public/fonts.css;`);
  expect(policy).toContain(`font-src data: ${origin}/public/fonts/;`);
  expect(policy).toContain("connect-src 'none'");
  expect(policy).not.toMatch(/'self'|\*| https:\/\/cloud\.example[;\s]/);
  const document = codeFrameDocument({ body: "<p>Hi</p>", locale: "en", theme: "light", kit });
  expect(document).toContain(`<link rel="stylesheet" href="${kit.css}">`);
  expect(document.indexOf(policy)).toBeLessThan(document.indexOf(kit.css));
  // A kit whose files leave its path, or whose origin is no origin, is not loaded at all.
  for (const wrong of [
    { ...kit, css: "https://evil.example/public/code-kit/kit.css" },
    { ...kit, css: `${origin}/api/secret` },
    { ...kit, origin: `${origin}/path` },
    { ...kit, origin: "javascript:alert(1)" },
  ])
    expect(codeFrameDocument({ body: "", locale: "en", theme: "light", kit: wrong })).toBe(
      codeFrameDocument({ body: "", locale: "en", theme: "light" }),
    );
});

test("a declarative shadow root in the page's HTML stays a plain template, so nothing hides from the bridge", () => {
  const document = codeFrameDocument({
    body: '<template shadowrootmode="closed"><iframe></iframe></template><template ShadowRootMode="open">',
    locale: "en",
    theme: "light",
  });
  expect(document).not.toMatch(/\sshadowrootmode=/i);
  expect(document).toContain('<template data-shadowrootmode="closed">');
  expect(CODE_FRAME_POLICY).toContain("child-src 'none'");
  expect(CODE_FRAME_POLICY).toContain("fenced-frame-src 'none'");
});

test("Cloud's script never closes its own element, so it always parses inside the frame", () => {
  expect(CODE_FRAME_CLIENT).not.toMatch(/<\/script/i);
  expect(CODE_FRAME_CLIENT).not.toMatch(/<!--/);
});

test("without a script grant only Cloud's hashed script runs; with one the page's own scripts run too", () => {
  const scriptSrc = (policy: string) => policy.split("; ").find((part) => part.startsWith("script-src"));
  expect(CODE_FRAME_CLIENT_HASH).toBe(`'sha256-${createHash("sha256").update(CODE_FRAME_CLIENT).digest("base64")}'`);
  expect(scriptSrc(CODE_FRAME_POLICY)).toBe(`script-src ${CODE_FRAME_CLIENT_HASH}`);
  expect(scriptSrc(codeFramePolicy(null, true))).toBe("script-src 'unsafe-inline'");
  const plain = codeFrameDocument({ body: '<p onclick="x()">Hi</p>', locale: "en", theme: "light" });
  expect(plain).toContain(`content="${CODE_FRAME_POLICY}"`);
  // The document carries Cloud's script exactly as hashed.
  expect(plain).toContain(`<script>${CODE_FRAME_CLIENT}</script>`);
  expect(codeFrameDocument({ body: "", locale: "en", theme: "light", scripts: true })).toContain("script-src 'unsafe-inline'");
});

test("only pages using the kit with an approved script grant load the exact built UI script", () => {
  const origin = "https://cloud.example";
  const prefix = origin + "/public/code-kit/";
  const kit = {
    origin,
    css: prefix + "kit.css",
    html: prefix + "html-123456abcdef.css",
    elements: prefix + "elements-123456abcdef.css",
    script: prefix + "elements-123456abcdef.js",
  };
  const render = (body: string, scripts: boolean, script = kit.script) =>
    codeFrameDocument({ kit: { ...kit, script }, body, locale: "de", theme: "dark", scripts });
  const element = "<k2-date-input></k2-date-input>";
  const html = render(element, true);
  expect(html).toContain(`script-src 'unsafe-inline' ${kit.script};`);
  expect(html).toContain(`src="${kit.script}"`);
  expect(html).toContain(kit.elements);
  expect(html).toContain('class="k2-ui dark"');
  expect(render(element, false)).not.toContain(kit.script);
  expect(render('<button class="extra k2-btn">Go</button>', false)).toContain(kit.html);
  expect(render("<p>Simple</p>", true)).not.toContain("elements-");
  for (const bad of [kit.script + "?x", prefix + "other.js", kit.script.replace("cloud.example", "elsewhere.example")])
    expect(render(element, true, bad)).not.toContain(bad);
});
