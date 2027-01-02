import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { tableWithDeeds } from "../../test/row-deeds-0.103.0-fixture";

// The "…" of a table's row has had a class of its own since #7612. An application that still uses Cloud 0.103.0 draws it as
// a `k2-btn` (test/row-deeds-0.103.0-fixture.ts) with the stylesheet of the newer Core. It may look different there, but it
// stands in its row, in sight, and can be pressed.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("the '…' that 0.103.0 draws stays in its row, in sight and under the pointer", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 760 } });
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>.ti { display: inline-block; width: 1em; height: 1em; }</style></head><body class="k2-ui">${tableWithDeeds}</body></html>`,
    );
    await settled(page);
    const rows = page.locator("tbody tr");
    expect(await rows.count()).toBe(3);
    for (const row of await rows.all()) {
      const button = row.locator("[data-row-deeds]");
      const [box, around] = [await button.boundingBox(), await row.boundingBox()];
      expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(24);
      expect(box!.y).toBeGreaterThanOrEqual(around!.y);
      expect(box!.y + box!.height).toBeLessThanOrEqual(around!.y + around!.height);
      expect(await button.evaluate((element) => getComputedStyle(element).opacity)).toBe("1");
      await button.click({ trial: true });
    }
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 20_000);
