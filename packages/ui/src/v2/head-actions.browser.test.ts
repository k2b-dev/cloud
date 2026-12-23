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
  const phone = width < 1024;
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

      // a deed with a symbol: its words are its hint, also where the phone shows the symbol alone (also a menu's)
      expect(await page.getByRole("button", { name: "Hinzufügen", exact: true }).getAttribute("data-k2-tip")).toBe("Hinzufügen");
      expect(await page.getByRole("button", { name: "Status", exact: true }).getAttribute("data-k2-tip")).toBeNull();
      const check = page.getByRole("button", { name: "Prüfen", exact: true });
      expect(await check.getAttribute("data-k2-tip")).toBe("Prüfen");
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

test("of two deeds with the same words, removing the first keeps the focused second; new words keep its button", async () => {
  await withPage(1440, async (page) => {
    const notes = page.locator('[data-k2-part="Section"]', { hasText: "Notizen" }).locator(".k2-sh-end .k2-btn");
    expect(await notes.count()).toBe(2);
    // the button that has the focus carries a mark of its own, so a new button in its place is told apart
    await notes.nth(1).evaluate((element: HTMLElement) => {
      element.dataset.probe = "kept";
      element.focus();
    });
    const kept = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.probe ?? null);
    await page.evaluate(() => window.__k2Notes?.("second"));
    await settled(page);
    expect(await notes.count()).toBe(1);
    expect(await kept()).toBe("kept");
    await page.evaluate(() => window.__k2Notes?.("renamed"));
    await settled(page);
    expect(await kept()).toBe("kept");
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Speichern");
    await page.keyboard.press("Enter");
    expect(await deeds(page)).toEqual(["Bearbeiten 2"]);
  });
}, 30_000);

test("removing the first and rebuilding the second in one step gives no button to another action", async () => {
  await withPage(1440, async (page) => {
    const notes = page.locator('[data-k2-part="Section"]', { hasText: "Notizen" }).locator(".k2-sh-end .k2-btn");
    expect(await notes.count()).toBe(2);
    // the first has the focus: its button must go with it, not pass to the rebuilt second
    await notes.nth(0).evaluate((element: HTMLElement) => {
      element.dataset.probe = "first";
      element.focus();
    });
    await notes.nth(1).evaluate((element: HTMLElement) => {
      element.dataset.probe = "second";
    });
    await page.evaluate(() => window.__k2Notes?.("both"));
    await settled(page);
    expect(await notes.count()).toBe(1);
    expect(await notes.nth(0).textContent()).toBe("Speichern");
    expect(await notes.nth(0).getAttribute("data-probe")).not.toBe("first");
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.probe ?? null)).toBeNull();
    await page.keyboard.press("Enter");
    expect(await deeds(page)).toEqual([]);
    await notes.nth(0).click();
    expect(await deeds(page)).toEqual(["Bearbeiten 2"]);
  });
}, 30_000);

test("the keyboard opens a head's menu with Enter, and Escape gives the focus back to its button", async () => {
  await withPage(1440, async (page) => {
    const add = page.getByRole("button", { name: "Hinzufügen", exact: true });
    await add.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Position", exact: true }).waitFor({ state: "visible" });
    expect(await add.getAttribute("aria-expanded")).toBe("true");
    await page.keyboard.press("Escape");
    await page.getByRole("menuitem", { name: "Position", exact: true }).waitFor({ state: "hidden" });
    await settled(page);
    expect(await add.evaluate((element) => element === document.activeElement)).toBe(true);
  });
}, 30_000);
