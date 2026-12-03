import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../test/browser";
import type {} from "../../../test/v2-adapter-handlers.client";
import { bundleV2Entry } from "../../../test/v2-bundle";

// The adapter's contract for handlers (adapter.tsx), which `Menu keepFocus` stands on: an author's handler for an event
// type that core handles too runs before core's, and its `preventDefault` skips core's. If a core update or a change of
// the adapter breaks either half, this test fails before a menu quietly takes the focus from an editor again.

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-adapter-handlers.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (cancel: boolean, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent('<!doctype html><html lang="de"><body><div id="root"></div></body></html>');
    await page.evaluate((value) => Object.assign(window, { __k2AdapterCancel: value }), cancel);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

test("an author's handler runs before core's: core still opens the menu after it", async () => {
  await withPage(false, async (page) => {
    await page.getByRole("button", { name: "Menü" }).focus();
    await page.keyboard.press("ArrowDown");
    await page.getByRole("menu").waitFor({ state: "visible" });
    expect(await page.evaluate(() => window.__k2AdapterOrder)).toEqual(["author", "core opened"]);
  });
});

test("an author's preventDefault skips core's handler: the menu stays closed", async () => {
  await withPage(true, async (page) => {
    await page.getByRole("button", { name: "Menü" }).focus();
    await page.keyboard.press("ArrowDown");
    await settled(page);
    expect(await page.evaluate(() => window.__k2AdapterOrder)).toEqual(["author"]);
    expect(await page.getByRole("menu").count()).toBe(0);
  });
});
