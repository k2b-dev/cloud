import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled, waitInPage } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-mark-picture.client";

// A picture may be transparent: once it is shown, the symbol under it leaves. While it loads and when it fails, the
// symbol is what stands there.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-mark-picture.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("the symbol stays while a picture loads and when it fails, and leaves once it is shown", async () => {
  const page = await browser.newPage();
  const errors = pageErrors(page);
  const arrive = Promise.withResolvers<void>();
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    // a picture whose left half is transparent
    const url = await page.evaluate(() => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 40, height: 40 });
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#dc2626";
      context.fillRect(20, 0, 20, 40);
      return canvas.toDataURL("image/png");
    });
    const half = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
    await page.route("https://mark-picture.test/**", async (route) => {
      await arrive.promise;
      await route.fulfill({ contentType: "image/png", body: route.request().url().endsWith("/half.png") ? half : "no picture" });
    });
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    const marks = (state: string) =>
      page.locator(`[data-case="${state}"] > .k2-mk`).evaluateAll((elements) =>
        elements.map((mark) => ({
          image: mark.getAttribute("data-image"),
          symbol: getComputedStyle(mark.querySelector(":scope > .k2-icon")!).visibility,
        })),
      );
    const three = (image: string, symbol: string) => Array.from({ length: 3 }, () => ({ image, symbol }));

    // held back: nothing has arrived
    expect(await marks("shown")).toEqual(three("", "visible"));
    expect(await marks("failed")).toEqual(three("", "visible"));

    arrive.resolve();
    await waitInPage(
      page,
      "the pictures loaded or failed",
      () =>
        document.querySelectorAll('[data-case="shown"] > [data-image="shown"]').length === 3 &&
        document.querySelectorAll('[data-case="failed"] > [data-image="failed"]').length === 3,
    );
    await settled(page);
    expect(await marks("shown")).toEqual(three("shown", "hidden"));
    expect(await marks("failed")).toEqual(three("failed", "visible"));
    // the type on the corner is not the symbol and stays
    await page.locator('[data-case="shown"] .k2-mk-kind').waitFor({ state: "visible" });
    expect(errors).toEqual([]);
  } finally {
    arrive.resolve();
    await page.close();
  }
}, 30_000);
