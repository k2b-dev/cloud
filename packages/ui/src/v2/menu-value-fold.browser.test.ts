import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-menu-value-fold.client";

// Menus named by a value in tight places (test/v2-menu-value-fold.client.tsx): the width they keep is that of the
// choice whose chosen option they show, never of another choice with the same words; a very long option never pushes
// the button out of a narrow head; and a folded deed keeps its name, without the unseen values it holds.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-menu-value-fold.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** The page in a window of `width` px, its column `column` px wide. */
const withPage = async (width: number, column: number, run: (page: Page) => Promise<void>, filter = false) => {
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root" style="width: ${column}px"></div></body></html>`,
    );
    if (filter) await page.evaluate(() => Object.assign(window, { __k2FoldFilter: true }));
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

test("1440: a menu keeps the width of the choice whose chosen option it shows, not of another choice with the same words", async () => {
  await withPage(1440, 1440, async (page) => {
    const reserved = () =>
      page
        .getByRole("button", { name: /^Ansicht: / })
        .evaluate((button) => [...button.querySelectorAll(".k2-btn-label > [data-value]")].map((part) => part.getAttribute("data-value")));
    expect(await reserved()).toEqual(["Tag", "Woche"]);
    const width = () =>
      page.getByRole("button", { name: /^Ansicht: / }).evaluate((button) => Math.round(button.getBoundingClientRect().width));
    const day = await width();
    await page.evaluate(() => window.__k2FoldView!("week"));
    await settled(page);
    expect(await width()).toBe(day);
  });
});

test("390: a very long option leaves the button in the head, and the short value it shows keeps its words whole", async () => {
  await withPage(390, 390, async (page) => {
    const found = await page.getByRole("button", { name: "Textstil: Normal", exact: true }).evaluate((button) => {
      const head = button.closest(".k2-bar")!.getBoundingClientRect();
      const box = button.getBoundingClientRect();
      const shown = button.querySelector<HTMLElement>(".k2-btn-label > :not([aria-hidden], .k2-hidden-text)")!;
      return { inside: box.left >= head.left - 0.5 && box.right <= head.right + 0.5, whole: shown.scrollWidth <= shown.clientWidth };
    });
    expect(found).toEqual({ inside: true, whole: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
});

test("320: a deed named by its value folds into the bar's '…' under its own name, without its unseen values", async () => {
  await withPage(1440, 320, async (page) => {
    const bar = page.locator(".k2-bar[data-selecting]");
    await bar.getByRole("button", { name: "Normal", exact: true }).waitFor({ state: "hidden" });
    await bar.locator(".k2-bar-fold").getByRole("button").click();
    const menu = page.locator('[data-k2-part="Menu"]:visible').first();
    await menu.waitFor();
    expect(await menu.getByRole("menuitem").allTextContents()).toContain("Normal");
    expect(await menu.getByRole("menuitem", { name: /NormalNormal|NormalH1/ }).count()).toBe(0);
  });
});

for (const width of [1440, 390])
  test(`${width}: beside an empty FilterBar in the head's row, a very long option leaves the button and the head within the column`, async () => {
    await withPage(
      width,
      width,
      async (page) => {
        const found = await page.getByRole("button", { name: "Textstil: Normal", exact: true }).evaluate((button) => {
          const bar = button.closest(".k2-bar")!;
          const head = bar.getBoundingClientRect();
          const box = button.getBoundingClientRect();
          const shown = button.querySelector<HTMLElement>(".k2-btn-label > :not([data-value], .k2-hidden-text)")!;
          return {
            inside: box.left >= head.left - 0.5 && box.right <= head.right + 0.5,
            barFits: bar.scrollWidth <= bar.clientWidth + 1 && head.right <= innerWidth + 0.5,
            whole: shown.scrollWidth <= shown.clientWidth,
          };
        });
        expect(found).toEqual({ inside: true, barFits: true, whole: true });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      },
      true,
    );
  });
