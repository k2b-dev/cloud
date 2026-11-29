import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import { measureV2Layout } from "./testing";

// Reading text with `images` (#4546, a Spaces task's description): an image of this site loads and is at most as wide
// as the text; an image of another site shows its words and asks that site for nothing. The image's box stands before
// it arrives, so the text below never moves: the size the app knows (`imageSize`) or, without one, a box of 16:9 at
// the text's width that the image fills without being cut.

const root = mkdtempSync(resolve(tmpdir(), "k2-v2-prose-images-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { Prose } = await import("./content");
const { createComponent } = await import("solid-js");
const { renderToString } = await import("solid-js/web");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const markdown =
  "Der Grundriss der Werkstatt:\n\n![Grundriss](/api/spaces/files/plan)\n\n![Zähler](https://tracker.example/pixel.png)\n\nDanach die Regale.";
// a plan far wider than any text: 1600 × 400
const plan = '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="400"><rect width="1600" height="400" fill="#c7d2fe"/></svg>';
const planSize = (url: string) => (url === "/api/spaces/files/plan" ? { width: 1600, height: 400 } : undefined);

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** The page with the server's Prose; the plan arrives only once `release` is called. */
const open = async (width: number, sized: boolean) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  const errors = pageErrors(page);
  const elsewhere: string[] = [];
  let release = () => {};
  const arrived = new Promise<void>((done) => {
    release = done;
  });
  const prose = renderToString(() => createComponent(Prose, { markdown, images: true, imageSize: sized ? planSize : undefined }));
  await page.route("https://tracker.example/**", (route) => {
    elsewhere.push(route.request().url());
    return route.abort();
  });
  await page.route("http://cloud.test/**", async (route) => {
    if (new URL(route.request().url()).pathname !== "/api/spaces/files/plan")
      return route.fulfill({
        contentType: "text/html",
        body:
          `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head>` +
          `<body style="margin:0"><div class="k2-ui"><section class="k2-pane" data-k2-part="Pane" aria-label="Aufgabe"><div class="k2-scroll">${prose}</div></section></div></body></html>`,
      });
    await arrived;
    return route.fulfill({ contentType: "image/svg+xml", body: plan });
  });
  await page.goto("http://cloud.test/app/spaces", { waitUntil: "domcontentloaded" });
  return { page, errors, elsewhere, release };
};

/** The image's box and where the text below it starts. */
const look = (page: Page) =>
  page.evaluate(() => {
    const text = document.querySelector(".k2-prose")!;
    const image = document.querySelector<HTMLImageElement>(".k2-prose img")!;
    const box = image.getBoundingClientRect();
    const style = getComputedStyle(text);
    const inner = text.getBoundingClientRect().width - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
    const below = [...text.querySelectorAll("p")].find((paragraph) => paragraph.textContent?.includes("Regale"))!;
    return {
      images: document.querySelectorAll(".k2-prose img").length,
      words: text.textContent?.includes("Zähler"),
      within: box.width <= inner + 0.5,
      ratio: Math.round((box.width / box.height) * 10) / 10,
      below: Math.round(below.getBoundingClientRect().top),
    };
  });

const loaded = (page: Page) =>
  page.waitForFunction(() => {
    const image = document.querySelector<HTMLImageElement>(".k2-prose img");
    return image?.complete === true && image.naturalWidth > 0;
  });

for (const width of [1440, 390])
  for (const sized of [true, false])
    test(`at ${width}, ${sized ? "its size known" : "its size unknown"}: an image of this site stands in its box before it arrives, the text below never moves, one of another site asks it for nothing`, async () => {
      const { page, errors, elsewhere, release } = await open(width, sized);
      try {
        // settled: the plan is held back on purpose, and WebKit's settle waits for it; the box must stand already
        await page.waitForFunction(
          () =>
            new Promise((done) =>
              requestAnimationFrame(() => requestAnimationFrame(() => done(document.querySelector(".k2-prose img") !== null))),
            ),
        );
        const before = await look(page);
        release();
        await loaded(page);
        await settled(page);
        const after = await look(page);
        // the known size keeps the plan's 4:1; an unknown one the box of 16:9, which the plan fills uncut
        expect(after).toEqual({ images: 1, words: true, within: true, ratio: sized ? 4 : 1.8, below: before.below });
        expect(before.ratio).toBe(after.ratio);
        expect(elsewhere).toEqual([]);
        expect((await measureV2Layout(page)).problems).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });
