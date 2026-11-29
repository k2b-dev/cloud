import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/v2-action-items.client";
import { bundleV2Entry } from "../../test/v2-bundle";

// An `Action` with `items` (test/v2-action-items.client.tsx: a selection whose deed "Später" carries its times): as a
// button it opens them as a menu; where the bar folds it (its deeds stand as symbols below 600 px, so a column of 320), it is a submenu entry of the bar's "…", on the phone a next
// step of the sheet. Chromium and WebKit.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0 auto 0 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-action-items.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** The selection in a column of `column` px, in a window of `width` px (a phone below 768). */
const withPage = async (width: number, column: number, run: (page: Page) => Promise<void>) => {
  const phone = width < 768;
  const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root" style="width: ${column}px"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const bar = ".k2-bar[data-selecting]";
const deeds = (page: Page) => page.evaluate(() => window.__k2Deeds ?? []);

test('1200 px: every deed stands; "Später" is a menu button with its chevron and opens its times', async () => {
  await withPage(1440, 1200, async (page) => {
    const later = page.locator(bar).getByRole("button", { name: "Später" });
    expect(await later.isVisible()).toBe(true);
    expect(await later.getAttribute("aria-haspopup")).toBe("menu");
    expect(await later.locator('.k2-icon[data-name="chevron-down"]').count()).toBe(1);
    // nothing folded, so the bar has no "…"
    expect(await page.locator(`${bar} .k2-bar-fold:not([hidden])`).count()).toBe(0);
    await later.click();
    const menu = page.locator('[data-k2-part="Menu"]:visible');
    await menu.waitFor();
    expect(await menu.getByRole("menuitem").allTextContents()).toEqual(["In einer Stunde", "Morgen früh", "Nächste Woche"]);
    await menu.getByRole("menuitem", { name: "Morgen früh" }).click();
    expect(await deeds(page)).toEqual(["Morgen früh"]);
  });
}, 30_000);

test('320 px: "Später" folds into the bar\'s "…" as a submenu with its times', async () => {
  await withPage(1440, 320, async (page) => {
    expect(await page.locator(bar).getByRole("button", { name: "Später" }).isVisible()).toBe(false);
    const more = page.locator(`${bar} .k2-bar-fold`).getByRole("button");
    await more.click();
    const menu = page.locator('[data-k2-part="Menu"]:visible').first();
    await menu.waitFor();
    const later = menu.getByRole("menuitem", { name: "Später" });
    expect(await later.getAttribute("aria-haspopup")).toBe("menu");
    await later.click();
    await settled(page);
    const times = page.locator('[data-k2-part="Menu"]:visible').last();
    expect(await times.getByRole("menuitem").allTextContents()).toEqual(["In einer Stunde", "Morgen früh", "Nächste Woche"]);
    await times.getByRole("menuitem", { name: "Nächste Woche" }).click();
    expect(await deeds(page)).toEqual(["Nächste Woche"]);
  });
}, 30_000);

test('390 px, a phone: the "…" opens as a sheet, and "Später" leads to its times as the next step', async () => {
  await withPage(390, 320, async (page) => {
    const more = page.locator(`${bar} .k2-bar-fold`).getByRole("button");
    await more.click();
    // the phone's menu is a sheet that slides in
    await settled(page);
    await page.getByRole("menuitem", { name: "Später" }).click();
    await settled(page);
    await page.getByRole("menuitem", { name: "In einer Stunde" }).click();
    expect(await deeds(page)).toEqual(["In einer Stunde"]);
  });
}, 30_000);
