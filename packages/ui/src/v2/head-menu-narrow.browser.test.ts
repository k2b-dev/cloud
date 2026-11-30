import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-head-menu-narrow.client";
import { measureV2Layout } from "./testing";

// A worded Menu in a narrow head (test/v2-head-menu-narrow.client.tsx, W2's Book head): below 600 px it gives up its words
// and its chevron as the head's buttons do, a symbol button of the control's width, its words still its name; so the
// face beside it keeps its place at 390. On a wide screen it keeps words and chevron.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-head-menu-narrow.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, dark: boolean, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"${dark ? ' data-theme="dark"' : ""}><div id="root"></div></body></html>`,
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

const menu = (page: Page) =>
  page.evaluate(() => {
    const trigger = [...document.querySelectorAll<HTMLElement>('[data-slot="head"] .k2-btn')].find((button) =>
      button.textContent?.includes("Ansicht"),
    )!;
    const chevron = trigger.querySelector<HTMLElement>('.k2-icon[data-name="chevron-down"]');
    const face = document.querySelector<HTMLElement>('[data-slot="head"] .k2-av')!;
    return {
      width: Math.round(trigger.getBoundingClientRect().width),
      chevron: chevron ? chevron.getClientRects().length > 0 : false,
      words: trigger.querySelector<HTMLElement>(".k2-btn-label")!.getBoundingClientRect().width > 2,
      face: face.getClientRects().length > 0 && face.getBoundingClientRect().width > 0,
    };
  });

for (const dark of [false, true])
  test(`at 390${dark ? " in dark" : ""} the worded menu of a narrow head is a symbol button, as its buttons are, and the face stays`, async () => {
    await withPage(390, dark, async (page) => {
      const found = await menu(page);
      // the width of a symbol button of the head (36), as a button with a symbol and words has there
      expect(found).toEqual({ width: 36, chevron: false, words: false, face: true });
      // its words stay its name, and it opens and acts
      const trigger = page.getByRole("button", { name: "Ansicht" });
      await trigger.click();
      await page.getByRole("menuitemcheckbox", { name: "Volle Breite" }).click();
      expect(await page.evaluate(() => window.__k2HeadMenuPicked)).toBe("wide");
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  });

for (const width of [1024, 1440])
  test(`at ${width} the worded menu keeps its words and its chevron`, async () => {
    await withPage(width, false, async (page) => {
      const found = await menu(page);
      expect([found.chevron, found.words]).toEqual([true, true]);
      expect(found.width).toBeGreaterThan(60);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  });
