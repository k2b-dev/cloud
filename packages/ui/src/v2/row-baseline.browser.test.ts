import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-baseline.client";
import { measureV2Layout } from "./testing";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const fonts = [
  ["onest", 400],
  ["onest", 500],
  ["onest", 600],
  ["geist-mono", 400],
]
  .map(([family, weight]) => {
    const file = resolve(import.meta.dir, `../../node_modules/@fontsource/${family}/files/${family}-latin-${weight}-normal.woff2`);
    return `@font-face{font-family:"${family === "onest" ? "Onest" : "Geist Mono"}";font-weight:${weight};src:url(data:font/woff2;base64,${readFileSync(file).toString("base64")})}`;
  })
  .join("");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-baseline.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  test(`${width} px: table and list texts share a baseline without growing their rows`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="de"><head><style>${fonts}${css}</style><style>html,body{margin:0;height:100%}body.k2-ui{--k2-font-mono:"Geist Mono",monospace}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      );
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Mounted === true);
      await page.evaluate(() => document.fonts.ready);
      await settled(page);
      const rows = await page.evaluate(() =>
        [...document.querySelectorAll(".k2-table tbody tr, .k2-list > .k2-row")].map((row) => {
          const before = row.getBoundingClientRect().height;
          const baselines = [...row.querySelectorAll("[data-baseline]")].map((text) => {
            // An empty inline-block's bottom margin edge IS its baseline. Zero dimensions let the browser expose the
            // actual inline baseline, including font fallback/ascent, without guessed font metrics or changing the line.
            const probe = document.createElement("span");
            probe.style.cssText = "display:inline-block;width:0;height:0;padding:0;margin:0;border:0;vertical-align:baseline";
            text.append(probe);
            const y = probe.getBoundingClientRect().top;
            probe.remove();
            return { name: text.getAttribute("data-baseline"), y };
          });
          const iconOffsets = [...row.querySelectorAll(".k2-row-title .k2-icon, .k2-cell-line .k2-text > .k2-icon")].map((icon) => {
            const text = icon.parentElement!;
            const style = getComputedStyle(text);
            const context = document.createElement("canvas").getContext("2d")!;
            context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
            const xHeight = context.measureText("x").actualBoundingBoxAscent;
            const rect = icon.getBoundingClientRect();
            const baseline = baselines.find((item) => item.name === "deviation")!.y;
            return Math.abs(rect.top + rect.height / 2 - (baseline - xHeight / 2));
          });
          return { before, after: row.getBoundingClientRect().height, baselines, iconOffsets };
        }),
      );
      for (const row of rows) {
        expect(row.after).toBe(row.before);
        const ys = row.baselines.map((text) => text.y);
        expect(Math.max(...ys) - Math.min(...ys), JSON.stringify(row)).toBeLessThanOrEqual(0.5);
        for (const offset of row.iconOffsets) expect(offset).toBeLessThanOrEqual(0.5);
      }
      expect(rows.map((row) => row.before)).toEqual(width === 390 ? [40, 44, 60] : [40, 44, 40]);
      expect(
        await page
          .locator('.k2-table :is([data-baseline="number"], [data-baseline="code"])')
          .evaluateAll((elements) => elements.every((element) => getComputedStyle(element).fontVariantNumeric === "tabular-nums")),
      ).toBe(true);
      // figures line up in the columns only; a row's words keep the font's proportional figures
      const figures = (selector: string) =>
        page
          .locator(selector)
          .evaluateAll((elements) => [...new Set(elements.map((element) => getComputedStyle(element).fontVariantNumeric))]);
      expect(await figures(".k2-list > .k2-row .k2-row-title")).toEqual(["normal"]);
      expect(await figures(".k2-list > .k2-row :is(.k2-row-time, .k2-row-end, .k2-row-marks)")).toEqual(["tabular-nums"]);
      expect(
        await page
          .locator('[data-baseline="unit"]')
          .evaluateAll((elements) => elements.every((element) => getComputedStyle(element).fontSize === "13px")),
      ).toBe(true);
      expect((await measureV2Layout(page)).problems).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 20_000);
