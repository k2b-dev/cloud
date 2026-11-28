import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../ui/test/browser";
import { FONT_FALLBACK_HEAD, FONT_PRELOAD_LINKS } from "./font-preloads";

// Cloud's font head on a page whose Plex faces come from a real HTTP server, late or in time. A route held in
// Playwright is no late font: WebKit keeps such a face failed, while a download that finishes after the first frame
// leaves it loaded (#4619). The faces are served as Core serves them: the @k2b/ui preset with `font-display: optional`
// (packages/core/scripts/font-assets.ts).
//
// The first-frame check decides once, before the first frame is painted: what a person sees never moves, and the same
// words rendered later look the same. A page whose faces all came in time shows Plex.

const presetPath = fileURLToPath(import.meta.resolve("@k2b/ui/fonts/plex.css"));
const fonts = (await readFile(presetPath, "utf8"))
  .replaceAll("./fonts/", "/public/fonts/")
  .replace(/font-display:\s*swap/g, "font-display:optional");
const v2 = await readFile(resolve(import.meta.dir, "../../../ui/src/v2/v2.css"), "utf8");
const words = [
  ["400", "Angebot Eichenplatten und Lieferung"],
  ["500", "Werkstatt Nord · Schichtbetrieb"],
  ["600", "Neues Widget anlegen"],
] as const;
const block = words
  .map(([weight, text]) => `<p class="k2-text" style="font-weight:${weight}; margin:0 0 8px; width:max-content">${text}</p>`)
  .join("");
const page = `<!doctype html><html lang="de"><head><meta charset="utf-8">${FONT_PRELOAD_LINKS}${FONT_FALLBACK_HEAD}<link rel="stylesheet" href="/public/fonts.css"><style>${v2}</style><script>
  // every frame from the first one: the boxes of the server's words, to a tenth of a pixel
  window.__frames = [];
  const record = () => {
    const boxes = [...document.querySelectorAll("#server p")].map((p) => { const r = p.getBoundingClientRect(); return [Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10]; });
    if (boxes.length) window.__frames.push(JSON.stringify(boxes));
    if (window.__frames.length < 600) requestAnimationFrame(record);
  };
  requestAnimationFrame(record);
</script></head><body class="k2-ui"><div id="server" style="padding:16px">${block}</div></body></html>`;

/** Delay in ms for each font file, by weight; a weight not named comes at once. */
let delays: Record<string, number> = {};
let server: ReturnType<typeof Bun.serve>;
let browser: Browser;
beforeAll(async () => {
  const files = resolve(dirname(presetPath), "fonts");
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/") return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8" } });
      if (path === "/public/fonts.css") return new Response(fonts, { headers: { "Content-Type": "text/css" } });
      if (path.startsWith("/public/fonts/")) {
        const weight = /-(\d00)-/.exec(path)?.[1] ?? "";
        if (delays[weight]) await Bun.sleep(delays[weight]);
        return new Response(Bun.file(resolve(files, basename(path))), { headers: { "Content-Type": "font/woff2" } });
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
    await tab.evaluate((html) => {
      const section = document.createElement("section");
      section.id = "later";
      section.style.cssText = "padding:16px";
      section.innerHTML = html;
      document.body.append(section);
    }, block);
    // fixed wait: every face has arrived
    await tab.waitForTimeout(Math.max(0, slowest + 300 - (performance.now() - opened)));
    await settled(tab);
    const result = await tab.evaluate(() => ({
      frames: (window as unknown as { __frames: string[] }).__frames,
      later: [...document.querySelectorAll("#later p")].map((p) => {
        const r = p.getBoundingClientRect();
        return [Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10];
      }),
      fallback: document.documentElement.getAttribute("data-k2-fonts") === "fallback",
    }));
    expect(errors).toEqual([]);
    return { ...result, server: JSON.parse(result.frames.at(-1)!) as number[][] };
  } finally {
    await tab.close();
  }
};

let fallbackWidths: number[] = [];
for (const [name, late, fallback] of [
  ["every face 1 s late", { "400": 1000, "500": 1000, "600": 1000 }, true],
  // 400 and 500 made the frame: they give way in that same frame, before anything is painted
  ["only the 600 face 1 s late", { "600": 1000 }, true],
  ["every face in time", {}, false],
] as const)
  for (const inFlight of [true, false])
    test(`${name}, rendered ${inFlight ? "while late faces are on their way" : "after they arrived"}: nothing moves, and the same words look the same`, async () => {
      delays = late;
      const { frames, server: shown, later, fallback: pinned } = await visit(inFlight);
      expect(pinned).toBe(fallback);
      // one geometry from the first frame on
      expect([...new Set(frames)]).toEqual([frames[0]!]);
      expect(later).toEqual(shown);
      const widths = shown.map(([width]) => width!);
      if (fallback) fallbackWidths = widths;
      // Plex sets these words narrower than the fallback; the same widths would mean the faces were not used
      else expect(widths.some((width, index) => Math.abs(width - fallbackWidths[index]!) > 1)).toBe(true);
    }, 30_000);
