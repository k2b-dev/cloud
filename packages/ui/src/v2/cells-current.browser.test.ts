import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
const { CellsCurrentFixture } = await import("../../test/v2-cells-current.fixture");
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
  test(`${width}: current cells and their counts render on the server without cutting a number`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      const markup = renderToString(() => createComponent(CellsCurrentFixture, {}));
      expect(markup.match(/aria-current="true"/g)?.length).toBe(2);
      await page.route("http://k2-cells-current.test/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}.frame{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div class="frame">${markup}</div></body></html>`,
        });
      });
      await page.goto("http://k2-cells-current.test/");
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      await settled(page);
      const cells = await page.locator(".k2-cell").evaluateAll((cells) =>
        cells.map((cell) => {
          const count = cell.querySelector(".k2-cell-count");
          const arrow = cell.querySelector(".k2-cell-go");
          const label = cell.querySelector(".k2-cell-label > .k2-row-open")!;
          const number = count?.getBoundingClientRect();
          const go = arrow?.getBoundingClientRect();
          return {
            current: cell.getAttribute("aria-current"),
            tinted: getComputedStyle(cell).backgroundColor !== "rgba(0, 0, 0, 0)",
            cut: count ? count.scrollWidth > count.clientWidth : false,
            beside: number && go ? number.right <= go.left && label.getBoundingClientRect().right <= number.left : true,
            sameLine: number && go ? Math.abs(number.top - go.top) < 4 : true,
          };
        }),
      );
      expect(cells).toEqual([
        { current: "true", tinted: true, cut: false, beside: true, sameLine: true },
        { current: null, tinted: false, cut: false, beside: true, sameLine: true },
        { current: "true", tinted: true, cut: false, beside: true, sameLine: true },
        { current: null, tinted: false, cut: false, beside: true, sameLine: true },
      ]);
      await page.getByRole("link", { name: "Open", exact: true }).focus();
      await page.keyboard.press("Enter");
      // page.url() follows navigation events and can trail a same-document jump; read the document's own hash instead
      await page.waitForFunction(() => location.hash === "#open");
      expect(await page.evaluate(() => location.hash)).toBe("#open");
    } finally {
      await page.close();
    }
  });
