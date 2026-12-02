import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
const { HeadSizesFixture } = await import("../../test/v2-head-sizes.fixture");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  test(`${width}: hero and section geometry is shared in server markup`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      const markup = renderToString(() => createComponent(HeadSizesFixture, {}));
      await page.route("http://k2-head-sizes.test/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/plex.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}.frame{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div class="frame">${markup}</div></body></html>`,
        });
      });
      await page.goto("http://k2-head-sizes.test/");
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      await settled(page);
      const found = await page.evaluate(() => ({
        ordinary: [...document.querySelectorAll(".k2-band:not([data-hero])")].map((element) => {
          const style = getComputedStyle(element);
          return [style.paddingTop, style.paddingBottom];
        }),
        heroes: [...document.querySelectorAll(".k2-band[data-hero],.k2-figures")].map((element) => {
          const style = getComputedStyle(element);
          return [style.paddingTop, style.paddingBottom];
        }),
        heads: [...document.querySelectorAll(".k2-sh")].map((element) => {
          const style = getComputedStyle(element);
          const title = getComputedStyle(element.querySelector("h2,h3")!);
          return { min: style.minHeight, type: `${title.fontSize}/${title.fontWeight}`, height: element.getBoundingClientRect().height };
        }),
      }));
      expect(found.heroes).toEqual([
        ["16px", "12px"],
        ["16px", "12px"],
      ]);
      expect(found.ordinary).toEqual([["12px", "12px"]]);
      for (const head of found.heads) {
        expect(head.min).toBe("52px");
        expect(head.type).toBe("13px/600");
        if (head.height) expect(head.height).toBeGreaterThanOrEqual(52);
      }
    } finally {
      await page.close();
    }
  });
