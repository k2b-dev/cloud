import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-tabs-dot.client";
import { measureV2Layout } from "./testing";

// Views with a state (test/v2-tabs-dot.client.tsx): a small dot at the top end of a tab, in the gap to the next one,
// whole also on the last tab; no tab moves when a dot comes or goes; the dot's word follows the tab's name for
// assistive technology, and stands in the menu of further views where the tab has no room.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-tabs-dot.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 700 } });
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

/** Each shown tab's left edge, and each dot: its size, whether it lies in the gap after its tab, and whether it shows. */
const tabs = (page: Page) =>
  page.evaluate(() => {
    const shown = [...document.querySelectorAll<HTMLElement>(".k2-tabs > .k2-tab")].filter(
      (tab) => getComputedStyle(tab).visibility !== "hidden",
    );
    return {
      lefts: shown.map((tab) => Math.round(tab.getBoundingClientRect().left)),
      dots: shown
        .map((tab, index) => {
          const dot = tab.querySelector<HTMLElement>(":scope > .k2-dot");
          if (!dot) return null;
          const box = dot.getBoundingClientRect();
          const words = tab.getBoundingClientRect();
          const next = shown[index + 1]?.getBoundingClientRect().left ?? Number.POSITIVE_INFINITY;
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return {
            tab: tab.firstChild?.textContent ?? "",
            size: Math.round(box.width),
            inGap: box.left >= words.right - 1 && box.right <= next,
            shows: hit === dot,
          };
        })
        .filter((dot) => dot !== null),
    };
  });

for (const width of [1440, 1024])
  test(`${width} px: dots stand whole in the gaps, and no tab moves when one comes or goes`, async () => {
    await withPage(width, async (page) => {
      const on = await tabs(page);
      expect(on.dots).toEqual([
        { tab: "Ablauf", size: 6, inGap: true, shows: true },
        { tab: "Prüfung", size: 6, inGap: true, shows: true },
        { tab: "Archiv", size: 6, inGap: true, shows: true },
      ]);
      await page.evaluate(() => window.__k2Unsaved?.(false));
      await settled(page);
      const off = await tabs(page);
      expect(off.dots.map((dot) => dot.tab)).toEqual(["Prüfung", "Archiv"]);
      expect(off.lefts).toEqual(on.lefts);
      await page.evaluate(() => window.__k2Unsaved?.(true));
      await settled(page);
      expect((await tabs(page)).lefts).toEqual(on.lefts);
      // the dot's word follows the tab's name
      await expect(page.getByRole("link", { name: "Ablauf 3 nicht gespeichert" }).count()).resolves.toBe(1);
      await expect(page.getByRole("link", { name: "Prüfung fehlgeschlagen" }).count()).resolves.toBe(1);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);

test("390 px: a tab without room goes into the menu of further views with its count and its state in words", async () => {
  await withPage(390, async (page) => {
    const hidden = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".k2-tabs > .k2-tab")]
        .filter((tab) => getComputedStyle(tab).visibility === "hidden")
        .map((tab) => tab.firstChild?.textContent ?? ""),
    );
    expect(hidden).toContain("Archiv");
    await page.locator(".k2-tabs-nav").getByRole("button", { name: /Mehr/ }).click();
    const archive = page.getByRole("menuitem", { name: /Archiv/ });
    await expect(archive.textContent()).resolves.toContain("12 · wartet");
    await page.keyboard.press("Escape");
    await settled(page);
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
}, 20_000);
