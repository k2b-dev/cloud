import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../ui/test/browser";
import { FONT_FALLBACK_HEAD, FONT_PRELOAD_LINKS, fontPreloadLinks } from "./font-preloads";

// The first-frame check of Cloud's font head (`FONT_FALLBACK_HEAD`) on a page whose Plex faces come from a real HTTP
// server, late or in time, served as Core serves them: the @k2b/ui preset with `font-display: optional`
// (apps/cloud/services/core/scripts/font-assets.ts). What it proves: the check decides right (a late preloaded face means the
// fallback, faces in time mean Plex), and its decision moves nothing a person saw, also when only one face is late.
//
// It does not show WebKit's mix itself (#4619): this small page never makes WebKit take a late face. The Code page test
// with the fonts a second late (apps/cloud/services/core/src/code/page.browser.test.ts) is the guard for that.

const presetPath = fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css"));
/** The preset's faces with `swap`, as an app outside Cloud or a test fixture serves them, and as Core serves them. */
const swapFonts = (await readFile(presetPath, "utf8")).replaceAll("./fonts/", "/public/fonts/");
const fonts = swapFonts.replace(/font-display:\s*swap/g, "font-display:optional");
const v2 = await readFile(resolve(import.meta.dir, "../../../ui/src/v2/v2.css"), "utf8");
const hrefs = (links: string) => [...links.matchAll(/href="([^"]+)"/g)].map((match) => match[1]!);
const preloaded = hrefs(FONT_PRELOAD_LINKS);
const words = [
  ["400", "Angebot Eichenplatten und Lieferung"],
  ["500", "Werkstatt Nord · Schichtbetrieb"],
  ["600", "Neues Widget anlegen"],
] as const;
/** The words in a v2 stack and, as a chart or a mail renders them, in a literal stack that names Plex. */
const block = (style = "") =>
  [
    ...words.map(
      ([weight, text]) => `<p class="k2-text" style="font-weight:${weight}; margin:0 0 8px; width:max-content; ${style}">${text}</p>`,
    ),
    `<p style="font-family:'Onest',monospace; margin:0; width:max-content; ${style}">Achsenbeschriftung 2026</p>`,
  ].join("");
/** Tells the server about each face that is in the browser. That the server has sent one does not say so (WebKit). */
const ARRIVED = `<script>new PerformanceObserver((list) => { for (const entry of list.getEntries()) if (entry.name.endsWith(".woff2")) fetch("/arrived"); }).observe({ type: "resource", buffered: true });</script>`;
const page = `<!doctype html><html lang="de"><head><meta charset="utf-8">${ARRIVED}${FONT_PRELOAD_LINKS}${FONT_FALLBACK_HEAD}<link rel="stylesheet" href="/public/fonts.css"><style>${v2}</style><script>
  // every frame from the first one: the boxes of the server's words, to a tenth of a pixel
  window.__frames = [];
  const record = () => {
    const boxes = [...document.querySelectorAll("#server p")].map((p) => { const r = p.getBoundingClientRect(); return [Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10]; });
    if (boxes.length) window.__frames.push(JSON.stringify(boxes));
    if (window.__frames.length < 600) requestAnimationFrame(record);
  };
  requestAnimationFrame(record);
</script></head><body class="k2-ui"><div id="server" style="padding:16px">${block()}</div></body></html>`;

/** A note as the server renders it: a bold word in a line of text. */
const note = `<p class="k2-text">Stell dich im <strong>Werkstattkanal</strong> kurz vor.</p>`;
const boldPage = `<!doctype html><html lang="de"><head><meta charset="utf-8">${ARRIVED}${fontPreloadLinks(note)}${FONT_FALLBACK_HEAD}<link rel="stylesheet" href="/public/fonts.css"><style>${v2}</style></head><body class="k2-ui">${note}</body></html>`;

/** Delay in ms for each font file, by weight; a weight not named comes at once. */
let delays: Record<string, number> = {};
/** How the faces are served: `optional` as Core does, or the preset's `swap`. */
let display: "optional" | "swap" = "optional";
/** The faces the open page preloads. */
let expected = preloaded;
/** The preloaded faces that arrived in the open page: `fonts.css` waits for them when every face is in time. */
let served = Promise.withResolvers<void>();
let count = 0;
let server: ReturnType<typeof Bun.serve>;
let browser: Browser;
beforeAll(async () => {
  const files = resolve(dirname(presetPath), "fonts");
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/bold") return new Response(boldPage, { headers: { "Content-Type": "text/html; charset=utf-8" } });
      if (path === "/") return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8" } });
      if (path === "/arrived") {
        if (++count === expected.length) served.resolve();
        return new Response(null, { status: 204 });
      }
      if (path === "/public/fonts.css") {
        // in time means in time: the stylesheet, which the first frame waits for, comes after the preloaded faces
        if (Object.keys(delays).length === 0) await served.promise;
        return new Response(display === "swap" ? swapFonts : fonts, { headers: { "Content-Type": "text/css" } });
      }
      if (path.startsWith("/public/fonts/")) {
        const weight = /-(\d00)-/.exec(path)?.[1] ?? "";
        // fixed wait: a real late download, not a held route; WebKit treats only that one as arrived (#4619)
        if (delays[weight]) await Bun.sleep(delays[weight]);
        const body = await Bun.file(resolve(files, basename(path))).arrayBuffer();
        return new Response(body, { headers: { "Content-Type": "font/woff2" } });
      }
      return new Response("", { status: 404 });
    },
  });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

/** Opens the page and renders the same words again as the client would, while late faces are on their way or after. */
const visit = async (inFlight: boolean) => {
  served = Promise.withResolvers<void>();
  count = 0;
  const tab = await browser.newPage({ viewport: { width: 1024, height: 400 } });
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  const slowest = Math.max(0, ...Object.values(delays));
  try {
    const opened = performance.now();
    await tab.goto(server.url.href);
    await tab.waitForFunction(() => (window as unknown as { __frames: string[] }).__frames.length > 0);
    // fixed wait: the client renders at a moment the network decides, before or after the late faces arrive
    await tab.waitForTimeout(Math.max(0, (inFlight ? slowest - 300 : slowest + 200) - (performance.now() - opened)));
    await tab.evaluate(
      ([later, sans, mono, onest]) => {
        const add = (id: string, html: string) => {
          const section = document.createElement("section");
          section.id = id;
          section.style.cssText = "padding:16px";
          section.innerHTML = html;
          document.body.append(section);
        };
        add("later", later!);
        // the fallbacks the page shows without Onest, measured in this page and this engine
        add("sans", sans!);
        add("mono", mono!);
        // the same words in Onest itself; without its faces they would be as wide as in monospace
        add("onest", onest!);
      },
      [
        block(),
        block("font-family:'Onest Fallback',system-ui,sans-serif"),
        block("font-family:monospace"),
        block("font-family:'Onest',monospace"),
      ],
    );
    // fixed wait: every face has arrived
    await tab.waitForTimeout(Math.max(0, slowest + 300 - (performance.now() - opened)));
    await settled(tab);
    const result = await tab.evaluate(() => {
      const of = (selector: string) =>
        [...document.querySelectorAll(selector)].map((p) => {
          const r = p.getBoundingClientRect();
          return [Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10];
        });
      return {
        frames: (window as unknown as { __frames: string[] }).__frames,
        later: of("#later p"),
        sans: of("#sans p"),
        mono: of("#mono p"),
        onest: of("#onest p"),
        // the Onest weights the page's text really loaded: by width alone, one could pass for another face
        loaded: [...document.fonts]
          .filter((face) => face.family.replace(/["']/g, "") === "Onest" && face.status === "loaded")
          .map((face) => face.weight),
        fallback: document.documentElement.getAttribute("data-k2-fonts") === "fallback",
      };
    });
    expect(errors).toEqual([]);
    return { ...result, server: JSON.parse(result.frames.at(-1)!) as number[][] };
  } finally {
    await tab.close();
  }
};

for (const [name, late, fallback] of [
  ["every face 1 s late", { "400": 1000, "500": 1000, "600": 1000 }, true],
  // 400 and 500 made the frame: they give way in that same frame, before anything is painted
  ["only the 600 face 1 s late", { "600": 1000 }, true],
  ["every face in time", {}, false],
] as const)
  for (const inFlight of [true, false])
    test(`${name}, rendered ${inFlight ? "while late faces are on their way" : "after they arrived"}: the check decides once, and nothing moves`, async () => {
      delays = late;
      const { frames, server: shown, later, sans, mono, onest, loaded, fallback: decided } = await visit(inFlight);
      expect(decided).toBe(fallback);
      // one geometry from the first frame on, and the same words rendered later look the same
      expect([...new Set(frames)]).toEqual([frames[0]!]);
      expect(later).toEqual(shown);
      // what the page shows: the fallback of each stack (the v2 words in sans-serif, the literal stack in monospace)
      // without Onest, sized close to it; in time the page shows the words in Onest itself
      const withoutOnest = [...sans.slice(0, words.length), mono[words.length]!];
      if (fallback) expect(shown).toEqual(withoutOnest);
      else {
        for (const weight of ["400", "500", "600"]) expect(loaded).toContain(weight);
        expect(shown).toEqual(onest);
      }
    }, 30_000);

// A `swap` face replaces the fallback on the whole page when it comes, so no page mixes: the check leaves it alone. It
// had taken Plex away from a Chat fixture that serves the preset with `swap` and no preloads, which kept the wider
// fallback and cut a dialog's button at 390 px (merge groups of #4634).
test("faces served with swap, 1 s late: the check leaves them alone, and the page shows Plex once they came", async () => {
  delays = { "400": 1000, "500": 1000, "600": 1000 };
  display = "swap";
  try {
    const { server: shown, onest, loaded, fallback: decided } = await visit(false);
    expect(decided).toBe(false);
    for (const weight of ["400", "500", "600"]) expect(loaded).toContain(weight);
    expect(shown).toEqual(onest);
  } finally {
    display = "optional";
  }
}, 30_000);

// A bold word the server rendered: without its preload Chromium asked for the 700 face after the first frame had begun
// and drew the word in the fallback for as long as the page stood.
test("a bold word of the server's text stands in Onest", async () => {
  delays = {};
  expected = hrefs(fontPreloadLinks(note));
  served = Promise.withResolvers<void>();
  count = 0;
  const tab = await browser.newPage({ viewport: { width: 1024, height: 400 } });
  const errors = pageErrors(tab);
  try {
    await tab.goto(new URL("/bold", server.url).href);
    await settled(tab);
    const { shown, onest } = await tab.evaluate(
      async (file) => {
        const word = document.querySelector("strong")!;
        const shown = word.getBoundingClientRect().width;
        // the same word in the face itself, under a name of its own that no first frame decides
        document.fonts.add(await new FontFace("Probe", `url("/public/fonts/${file}")`, { weight: "700" }).load());
        word.style.fontFamily = "Probe";
        return { shown, onest: word.getBoundingClientRect().width };
      },
      /onest-latin-700-normal-[0-9a-f]+\.woff2/.exec(fonts)![0],
    );
    expect(Math.abs(shown - onest)).toBeLessThan(0.1);
    expect(errors).toEqual([]);
  } finally {
    expected = preloaded;
    await tab.close();
  }
}, 30_000);
