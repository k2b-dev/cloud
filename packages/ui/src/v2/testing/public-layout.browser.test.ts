import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { assertV2Layout, measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs } from "../../../test/browser";

// Package exports and the built stylesheet, exactly as an external app uses them.
const css = readFileSync(new URL(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  test(`public assertion rejects a spacing wrapper and accepts library grouping at ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const row = '<div class="k2-row" data-k2-part="Row"><span class="k2-text">Delivery</span></div>';
    const content = async (body: string) => {
      await page.setContent(`<!doctype html><html lang="en"><head><style>${css}</style></head><body class="k2-ui">${body}</body></html>`);
    };
    try {
      // A wrapper without a box still breaks the direct-child spacing selector.
      await content(`<section class="k2-sec" data-k2-part="Section">${row}<div style="display:contents">${row}</div></section>`);
      const wrong = await measureV2Layout(page);
      expect(wrong.problems.some((problem) => problem.includes("wrapper"))).toBe(true);
      const failure = await assertV2Layout(page).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(Error);
      expect(String(failure)).toContain("wrapper");

      await content(`<section class="k2-sec" data-k2-part="Section">${row}${row}</section>`);
      await assertV2Layout(page);
    } finally {
      await page.close();
    }
  });
