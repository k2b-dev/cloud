import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/v2-bar-fold-redrawn.client";
import { bundleV2Entry } from "../../test/v2-bundle";

// Guard: a folded entry acts on the button that stands now. An app that makes its actions anew with the same words
// (Mail's selection, when what is chosen changes) gets new buttons; the fold's menu kept entries that pressed the old,
// detached ones, so a folded deed did nothing (found with mail v3's selection, 2026-12-09).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0 auto 0 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-bar-fold-redrawn.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("a folded deed acts on the button the app drew last, also after it drew its deeds again with the same words", async () => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 700 } });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root" style="width: 300px"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    const fold = page.locator(".k2-bar[data-selecting] .k2-bar-fold button");
    expect(await fold.count()).toBe(1);
    const press = async () => {
      await fold.click();
      const entries = page.getByRole("menuitem");
      await entries.first().waitFor();
      const label = (await entries.last().textContent())?.trim() ?? "";
      await entries.last().click();
      await page.getByRole("menu").waitFor({ state: "detached" });
      return label;
    };
    const first = await press();
    expect(await page.evaluate(() => window.__k2FoldPressed)).toEqual([`${first} 0`]);
    // the app draws its deeds again: the same words, new buttons
    await page.evaluate(() => window.__k2DrawAgain!());
    await settled(page);
    const second = await press();
    expect(second).toBe(first);
    expect(await page.evaluate(() => window.__k2FoldPressed)).toEqual([`${first} 0`, `${first} 1`]);
    // from the keys as well: Enter on the "…", the last entry, Enter
    await page.evaluate(() => window.__k2DrawAgain!());
    await settled(page);
    await fold.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem").first().waitFor();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.getByRole("menu").waitFor({ state: "detached" });
    expect(await page.evaluate(() => window.__k2FoldPressed)).toEqual([`${first} 0`, `${first} 1`, `${first} 2`]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);
