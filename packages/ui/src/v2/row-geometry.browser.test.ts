import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-geometry.client";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const font = readFileSync(
  resolve(import.meta.dir, "../../node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2"),
).toString("base64");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-row-geometry.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  test(`${width}px: baseline alignment preserves row boxes across content states`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await page.setContent(
        `<!doctype html><html><head><style>@font-face{font-family:"IBM Plex Sans";font-weight:400;src:url(data:font/woff2;base64,${font})}${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      );
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Mounted === true);
      await page.evaluate(() => document.fonts.ready);
      await settled(page);
      const boxes = () =>
        page.evaluate(() =>
          [...document.querySelectorAll(".k2-list > .k2-row, .k2-table tbody tr")].map((row) => {
            const { y, height } = row.getBoundingClientRect();
            return { y, height };
          }),
        );
      const pending = await boxes();
      await page.evaluate(() => window.__k2ReadyRows?.(true));
      await settled(page);
      const ready = await boxes();
      expect(ready).toEqual(pending);
      const offsets = await page.evaluate(() => {
        const baseline = (element: Element) => {
          const probe = document.createElement("span");
          probe.style.cssText = "display:inline-block;width:0;height:0;padding:0;margin:0;border:0;vertical-align:baseline";
          element.append(probe);
          const y = probe.getBoundingClientRect().y;
          probe.remove();
          return y;
        };
        return [...document.querySelectorAll(".k2-list > .k2-row")].flatMap((row) => {
          // A labeled action has its own line on the phone; its control owns the label's baseline.
          if (row.hasAttribute("data-action")) return [];
          const end = row.querySelector(".k2-row-end > .k2-text");
          if (!end) return [];
          const beside =
            row.hasAttribute("data-time") && row.getAttribute("data-lines") !== "1"
              ? row.querySelector(".k2-row-l2")!
              : row.querySelector(".k2-row-title")!;
          return [Math.abs(baseline(end) - baseline(beside))];
        });
      });
      expect(offsets).toHaveLength(6);
      for (const offset of offsets) expect(offset).toBeLessThanOrEqual(0.5);
      // Check the reverse transition too: every following row and table keeps its place when the status disappears.
      await page.evaluate(() => window.__k2ReadyRows?.(false));
      await settled(page);
      expect(await boxes()).toEqual(pending);
    } finally {
      await page.close();
    }
  }, 20_000);
