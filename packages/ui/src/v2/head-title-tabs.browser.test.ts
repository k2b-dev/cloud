import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-head-title-tabs.client";
import { measureV2Layout } from "./testing";

// A head with the page's name and its areas in one row (test/v2-head-title-tabs.client.tsx: a Path and Tabs in the
// head Bar's start): on a wide screen the tabs stand right beside the path, not at the far end of the head; on the
// phone the path gives way to the shell's bar as before, but the head and its tabs stay, and every area stays in reach
// (a tab, or an entry of "Mehr").

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-head-title-tabs.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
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

const areas = ["Allgemein", "Ablauf", "Anbindungen", "Zugriff", "Vorlagen"];

for (const width of [1440, 1024])
  test(`${width} px: the tabs stand right beside the path in one row`, async () => {
    await withPage(width, async (page) => {
      const found = await page.evaluate(() => {
        // the words of the path's last place, not its box (a box may stretch)
        const path = document.querySelector(".k2-path > b, .k2-path > :last-child")!.getBoundingClientRect();
        const tabs = document.querySelector(".k2-tabs-nav")!.getBoundingClientRect();
        const firstTab = document.querySelector(".k2-tabs-nav [role='tab'], .k2-tabs-nav a")!.getBoundingClientRect();
        return {
          gap: Math.round(firstTab.left - path.right),
          sameRow: Math.abs(path.top + path.height / 2 - (tabs.top + tabs.height / 2)) <= 2,
        };
      });
      expect(found.sameRow).toBe(true);
      // beside, with the room of a gap between them, not pushed to the far end
      expect(found.gap).toBeGreaterThan(8);
      expect(found.gap).toBeLessThanOrEqual(40);
      for (const area of areas)
        await expect(page.locator(".k2-tabs-nav").getByRole("link", { name: area, exact: true }).first().isVisible()).resolves.toBe(true);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);

test("390 px: the head and its tabs stay, the path gives way, and every area stays in reach", async () => {
  await withPage(390, async (page) => {
    const head = page.locator("[data-slot='head'] > .k2-bar");
    await expect(head.isVisible()).resolves.toBe(true);
    await expect(page.locator(".k2-path").isVisible()).resolves.toBe(false);
    await expect(page.locator(".k2-tabs-nav").getByRole("link", { name: "Allgemein", exact: true }).first().isVisible()).resolves.toBe(
      true,
    );
    // the areas without room fold into "Mehr"; together every area is there
    const shown: string[] = [];
    for (const area of areas)
      if (await page.locator(".k2-tabs-nav").getByRole("link", { name: area, exact: true }).first().isVisible()) shown.push(area);
    const more = page.locator(".k2-tabs-nav").getByRole("button", { name: /Mehr/ });
    if (shown.length < areas.length) {
      await more.click();
      for (const area of areas.filter((each) => !shown.includes(each)))
        await expect(page.getByRole("menuitem", { name: area }).count()).resolves.toBe(1);
      await page.keyboard.press("Escape");
    }
    // the tabs fill the head's row from its start
    const left = await page.evaluate(() => Math.round(document.querySelector(".k2-tabs-nav")!.getBoundingClientRect().left));
    expect(left).toBeLessThanOrEqual(16);
    await settled(page);
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
}, 20_000);
