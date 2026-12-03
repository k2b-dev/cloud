import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-canvas-sticky.client";

// `Canvas sticky` (test/v2-canvas-sticky.client.tsx): a drawing that flows in its pane, taller than the view, with a
// sticky foot. The foot holds at the bottom of the pane's scroll while the drawing runs below it; the canvas is no
// scroll box of its own and still cuts what leaves its sides. At 1440 and 390 px.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// the page of the test, and the letter's own CSS: inside a Canvas, CSS is free
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }" +
  ".letter-line { margin: 0; padding: 4px 16px; } .letter-foot { position: sticky; bottom: 0; height: 56px; background: #fff; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-canvas-sticky.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  test(`${width} px: a sticky canvas lets its foot hold at the bottom of the pane's scroll`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(2000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      );
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Mounted === true);
      await settled(page);
      const where = () =>
        page.evaluate(() => {
          const canvas = document.querySelector<HTMLElement>(".k2-canvas")!;
          const style = getComputedStyle(canvas);
          let scroller: HTMLElement | null = canvas.parentElement;
          while (
            scroller &&
            !(["auto", "scroll"].includes(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight)
          )
            scroller = scroller.parentElement;
          const view = scroller!.getBoundingClientRect();
          const foot = document.querySelector(".letter-foot")!.getBoundingClientRect();
          return {
            overflow: style.overflowY,
            footAtBottom: Math.abs(foot.bottom - Math.min(view.top + scroller!.clientHeight, innerHeight)) <= 1,
            scrolled: scroller!.scrollTop > 0,
            // the column's end fade gives way: it would wash out the foot
            fade: getComputedStyle(scroller!).maskImage,
          };
        });
      expect(await where()).toEqual({ overflow: "clip", footAtBottom: true, scrolled: false, fade: "none" });
      // halfway down, the foot still holds at the bottom of the view
      await page.mouse.move(width / 2, 400);
      await page.mouse.wheel(0, 600);
      await page.waitForFunction(() => document.querySelector(".k2-canvas")!.getBoundingClientRect().top < 0);
      expect(await where()).toEqual({ overflow: "clip", footAtBottom: true, scrolled: true, fade: "none" });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
