import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-head-actions.client";

// The deeds of a Section's and a Group's head are `Action`s as anywhere (test/v2-head-actions.client.tsx): one with
// `items` opens them as its menu (it was a dead button), one `busy` shows its progress and keeps its focus while the
// app rebuilds its actions, and the Group's "…" (`menu`) with `items` opens them too. On the phone the head keeps the
// symbol, and the words stay the name. Chromium and WebKit.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-head-actions.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const phone = width < 768;
  const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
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

const deeds = (page: Page) => page.evaluate(() => window.__k2Deeds ?? []);

/** Opens the head's button named `name` and takes the entry `entry` of its menu (a sheet on the phone). */
const choose = async (page: Page, name: string, entry: string) => {
  const button = page.getByRole("button", { name, exact: true });
  expect(await button.getAttribute("aria-haspopup")).toBe("menu");
  await button.click();
  await settled(page);
  await page.getByRole("menuitem", { name: entry, exact: true }).click();
  await settled(page);
};

for (const width of [1440, 390])
  test(`${width} px: head actions with items open their menu, a busy one shows progress and keeps its focus`, async () => {
    await withPage(width, async (page) => {
      await choose(page, "Hinzufügen", "Notiz");
      await choose(page, "Status", "Fehlt");
      await choose(page, "Mehr zur Lieferung", "Teilen");
      expect(await deeds(page)).toEqual(["Notiz", "Fehlt", "Teilen"]);

      // a deed with a symbol: its words are its hint, also where the phone shows the symbol alone
      const check = page.getByRole("button", { name: "Prüfen", exact: true });
      expect(await check.getAttribute("title")).toBe("Prüfen");
      expect(await check.getAttribute("aria-busy")).toBeNull();
      await check.focus();
      await page.evaluate(() => window.__k2Busy?.(true));
      await settled(page);
      expect(await check.getAttribute("aria-busy")).toBe("true");
      expect(await check.evaluate((element) => element === document.activeElement)).toBe(true);
      // busy, a press does nothing
      await check.evaluate((element: HTMLElement) => element.click());
      expect(await deeds(page)).toEqual(["Notiz", "Fehlt", "Teilen"]);
      await page.evaluate(() => window.__k2Busy?.(false));
      await settled(page);
      expect(await check.getAttribute("aria-busy")).toBeNull();
      expect(await check.evaluate((element) => element === document.activeElement)).toBe(true);
    });
  }, 30_000);
