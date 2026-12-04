import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-menu-value-width.client";
import { measureV2Layout } from "./testing";

// A menu named by a value (test/v2-menu-value-width.client.tsx, W3's calendar head and an editor's text style): its
// button is as wide as the longest value it can show from the first paint, so a new value changes its words and moves
// nothing beside it; `name` stands before the words in its name, which keeps the words.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-menu-value-width.client.tsx", "dom"), launchBrowser()]);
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

const geometry = (page: Page) =>
  page.evaluate(() => {
    const buttons = [...document.querySelectorAll<HTMLElement>('[data-slot="head"] .k2-btn')];
    const menu = buttons.find((button) => button.hasAttribute("data-menu"))!;
    const today = buttons.find((button) => button.textContent?.trim() === "Heute")!;
    const box = menu.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(menu.querySelector<HTMLElement>(".k2-btn-label > :not([aria-hidden])")!);
    const words = range.getBoundingClientRect();
    return {
      width: Math.round(box.width * 10) / 10,
      left: Math.round(box.left * 10) / 10,
      today: Math.round(today.getBoundingClientRect().left * 10) / 10,
      // the chosen words start where the button's words start, as in a field of choices
      words: Math.round((words.left - box.left) * 10) / 10,
    };
  });

for (const width of [1440, 1024])
  test(`at ${width} a menu named by its chosen value keeps one width for every option, and nothing beside it moves`, async () => {
    await withPage(width, false, async (page) => {
      const seen = [];
      for (const value of ["month", "day", "week", "agenda"]) {
        await page.evaluate((next) => window.__k2ChooseView!(next), value);
        await settled(page);
        seen.push(await geometry(page));
      }
      expect(new Set(seen.map((one) => one.width)).size).toBe(1);
      expect(new Set(seen.map((one) => one.left)).size).toBe(1);
      expect(new Set(seen.map((one) => one.today)).size).toBe(1);
      expect(new Set(seen.map((one) => one.words)).size).toBe(1);
      // the button's name is the chosen value alone, and the menu still opens and chooses
      await page.evaluate(() => window.__k2ChooseView!("month"));
      await settled(page);
      const trigger = page.getByRole("button", { name: "Monat", exact: true });
      await trigger.click();
      await page.getByRole("menuitemradio", { name: "Woche" }).click();
      await page.getByRole("button", { name: "Woche", exact: true }).waitFor();
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  });

const styleGeometry = (page: Page) =>
  page.evaluate(() => {
    const buttons = [...document.querySelectorAll<HTMLElement>('[data-slot="head"] .k2-btn')];
    const menu = buttons.filter((button) => button.hasAttribute("data-menu"))[1]!;
    const bold = buttons.find((button) => button.textContent?.trim() === "Fett")!;
    return {
      width: Math.round(menu.getBoundingClientRect().width * 10) / 10,
      bold: Math.round(bold.getBoundingClientRect().left * 10) / 10,
    };
  });

for (const width of [1440, 1024])
  test(`at ${width} a menu with its values keeps one width for all of them, also for one no option names, and its name says what they are`, async () => {
    await withPage(width, false, async (page) => {
      const seen = [];
      for (const value of ["Normal", "H1", "H2", "H5", "H6", "Normal"]) {
        await page.evaluate((next) => window.__k2SetStyle!(next), value);
        await settled(page);
        seen.push(await styleGeometry(page));
        // the name is the words with what they name before them: the words stay in it (label in name)
        await page.getByRole("button", { name: `Textstil: ${value}`, exact: true }).waitFor();
      }
      expect(new Set(seen.map((one) => one.width)).size).toBe(1);
      expect(new Set(seen.map((one) => one.bold)).size).toBe(1);
      // it opens and chooses as any menu does
      await page.getByRole("button", { name: "Textstil: Normal", exact: true }).click();
      await page.getByRole("menuitemradio", { name: "Überschrift 2" }).click();
      await page.getByRole("button", { name: "Textstil: H2", exact: true }).waitFor();
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  });
