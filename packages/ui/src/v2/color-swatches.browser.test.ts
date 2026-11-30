import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-color-swatches.client";
import { measureV2Layout } from "./testing";

// A colour as one of a few (test/v2-color-swatches.client.tsx): only a row of swatches, named by its field, one Tab
// stop; the arrows move, Enter picks, the chosen one carries its ring; no code field and no picker of an own colour.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-color-swatches.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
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
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

for (const width of [1440, 1024, 390])
  test(`${width} px: only the swatches, named by the field, picked by pointer and keys with a ring on the chosen one`, async () => {
    await withPage(width, async (page) => {
      const list = page.getByRole("listbox", { name: "Farbe" });
      expect(await list.getByRole("option").count()).toBe(10);
      // ten swatches stand in one row of the field
      const tops = await list
        .getByRole("option")
        .evaluateAll((options) => new Set(options.map((option) => Math.round(option.getBoundingClientRect().top))).size);
      expect(tops).toBe(1);
      // square, as the colours of a thing are: 22 px with a 7 px radius, 6 px apart (spaces-v2-mockup v7, settings)
      const swatches = await list.getByRole("option").evaluateAll((options) =>
        options.slice(0, 2).map((option) => {
          const box = option.getBoundingClientRect();
          return { left: box.left, size: `${box.width}x${box.height}`, radius: getComputedStyle(option).borderRadius };
        }),
      );
      expect(swatches.map(({ size, radius }) => [size, radius])).toEqual([
        ["22x22", "7px"],
        ["22x22", "7px"],
      ]);
      expect(swatches[1]!.left - swatches[0]!.left).toBe(28);
      // the mark in the chosen colour stands before them, centred on their row
      const mark = page.locator(".k2-color-preview > .k2-mk");
      const [markBox, firstBox] = await Promise.all([mark.boundingBox(), list.getByRole("option").first().boundingBox()]);
      expect(firstBox!.x - (markBox!.x + markBox!.width)).toBe(12);
      expect(Math.abs(markBox!.y + markBox!.height / 2 - (firstBox!.y + firstBox!.height / 2))).toBeLessThanOrEqual(1);
      // where the row must wrap (a narrow place), the mark stays beside the first row of swatches
      await list.evaluate((row) => {
        row.style.maxWidth = "150px";
      });
      const [wrappedMark, wrappedFirst] = await Promise.all([mark.boundingBox(), list.getByRole("option").first().boundingBox()]);
      expect(Math.abs(wrappedMark!.y + wrappedMark!.height / 2 - (wrappedFirst!.y + wrappedFirst!.height / 2))).toBeLessThanOrEqual(1);
      await list.evaluate((row) => {
        row.style.maxWidth = "";
      });
      // no code and no picker of an own colour
      expect(await page.getByRole("textbox").count()).toBe(0);
      expect(await page.locator(".k2-color-swatch").count()).toBe(0);
      // the chosen one is selected, with its ring
      const chosen = list.locator("[aria-selected='true']");
      expect(await chosen.count()).toBe(1);
      expect(await chosen.evaluate((option) => getComputedStyle(option).boxShadow)).toContain("0px 0px 0px 4px");
      // one Tab stop: on the chosen swatch
      const stops = await list
        .getByRole("option")
        .evaluateAll((options) => options.filter((option) => option.getAttribute("tabindex") === "0").length);
      expect(stops).toBe(1);
      // the arrows move, Enter picks
      await chosen.focus();
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Enter");
      await settled(page);
      expect(await page.evaluate(() => window.__k2Colour)).toBe("#0891b2");
      // a press picks
      await list.getByRole("option").first().click();
      await settled(page);
      expect(await page.evaluate(() => window.__k2Colour)).toBe("#2563eb");
      expect(await list.getByRole("option").first().getAttribute("aria-selected")).toBe("true");
      // the mark follows the chosen colour
      const tint = await mark.evaluate((element) => getComputedStyle(element).getPropertyValue("--k2-c").trim());
      expect(tint).toBe("#2563eb");
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);
