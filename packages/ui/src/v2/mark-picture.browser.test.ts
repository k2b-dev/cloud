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

test("a shown picture has no symbol behind it; a failed one keeps the symbol", async () => {
  const page = await browser.newPage();
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await waitInPage(
      page,
      "the pictures loaded or failed",
      () =>
        document.querySelectorAll('[data-case="shown"] > [data-image="shown"]').length === 3 &&
        document.querySelectorAll('[data-case="failed"] > [data-image="failed"]').length === 3,
    );
    await settled(page);
    const symbols = (state: string) =>
      page
        .locator(`[data-case="${state}"] > .k2-mk > .k2-icon`)
        .evaluateAll((icons) => icons.map((icon) => getComputedStyle(icon).visibility));
    expect(await symbols("shown")).toEqual(["hidden", "hidden", "hidden"]);
    expect(await symbols("failed")).toEqual(["visible", "visible", "visible"]);
    // the type on the corner is not the symbol and stays
    expect(await page.locator('[data-case="shown"] .k2-mk-kind').isVisible()).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);
