import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-nav-collapse.client";
import { measureV2Layout } from "./testing";

// A sidebar the person can put away (test/v2-nav-collapse.client.tsx): a button at the end of the sidebar's title row
// puts it away, the button at the start of the head brings it back, and the focus goes with each; the page holds the
// state. A mailbox of a person leads with their face. On the phone the sidebar is away anyway: no button for it.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-nav-collapse.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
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

const sidebarShown = (page: Page) => page.evaluate(() => document.querySelector<HTMLElement>(".k2-ws-side")!.checkVisibility());

for (const width of [1440, 1024])
  test(`${width} px: the sidebar goes away by its title row's button and comes back by the head's, the focus with it`, async () => {
    await withPage(width, async (page) => {
      const away = page.getByRole("button", { name: "Seitenleiste ausblenden" });
      const back = page.getByRole("button", { name: "Seitenleiste zeigen" });
      expect(await sidebarShown(page)).toBe(true);
      expect(await back.isVisible()).toBe(false);
      // a person's mailbox leads with their face, 20 px
      const face = await page
        .getByRole("link", { name: /Mira Solberg/ })
        .or(page.getByRole("button", { name: /Mira Solberg/ }))
        .locator(".k2-av")
        .evaluate((avatar) => `${Math.round(avatar.getBoundingClientRect().width)}`);
      expect(face).toBe("20");
      await away.click();
      await settled(page);
      expect(await page.evaluate(() => window.__k2Collapsed)).toEqual([true]);
      expect(await sidebarShown(page)).toBe(false);
      expect(await back.isVisible()).toBe(true);
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Seitenleiste zeigen");
      expect((await measureV2Layout(page)).problems).toEqual([]);
      await back.click();
      await settled(page);
      expect(await page.evaluate(() => window.__k2Collapsed)).toEqual([true, false]);
      expect(await sidebarShown(page)).toBe(true);
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Seitenleiste ausblenden");
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);

test("390 px: the sidebar is away on the phone, and no button speaks of it", async () => {
  await withPage(390, async (page) => {
    expect(await page.getByRole("button", { name: "Seitenleiste ausblenden" }).isVisible()).toBe(false);
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
}, 20_000);
