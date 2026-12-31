import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-menu-grows.client";

// A section that arrives in an open menu (test/v2-menu-grows.client.tsx) leaves the focus on its entry, whichever that
// is, and the arrow keys go on from there: beside its button at 1440 px, as a sheet at 390 px (#6739). So does a tick in
// a submenu, which gives every level new entries (#7551). The entry above it keeps its name, however long the value beside
// it gets.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";
const entries = ["In ein Fenster lösen", "Mit KI schreiben", "Groß schreiben", "Verwerfen"];
const grown = ["In ein Fenster lösen", "Entwurf kopieren", "Mit KI schreiben", "Groß schreiben", "Verwerfen"];

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-menu-grows.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 844 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
const focused = (page: Page) => page.evaluate(() => document.activeElement?.textContent?.trim());

for (const width of [1440, 390])
  for (const name of entries)
    test(`${width} px: "${name}" keeps the focus while a section arrives`, () =>
      open(width, async (page) => {
        await page.getByRole("button", { name: "Mehr" }).focus();
        await page.keyboard.press("Enter");
        await page.getByRole("menu").waitFor();
        for (let step = 0; step < entries.indexOf(name); step++) await page.keyboard.press("ArrowDown");
        expect(await focused(page)).toBe(name);
        await page.evaluate(() => window.__k2MenuGrows());
        await page.getByRole("menuitem", { name: "Entwurf kopieren" }).waitFor();
        await settled(page);
        expect(await page.getByRole("menuitem").allTextContents()).toEqual(grown);
        expect(await focused(page)).toBe(name);
        await page.keyboard.press("ArrowUp");
        expect(await focused(page)).toBe(grown.at(grown.indexOf(name) - 1));
      }));

for (const width of [1440, 390])
  test(`${width} px: an entry of a submenu keeps the focus when it is ticked, and the keys go on to the next one`, () =>
    open(width, async (page) => {
      const tick = (name: string) => page.getByRole("menuitemcheckbox", { name });
      await page.getByRole("button", { name: "Filter" }).focus();
      await page.keyboard.press("Enter");
      await page.getByRole("menuitem", { name: "Zustand" }).waitFor();
      await page.keyboard.press("ArrowRight");
      await tick("Offen").waitFor();
      await settled(page);
      for (const name of ["Offen", "In Arbeit", "Fertig", "Wartet auf eine Antwort des Lieferanten"]) {
        expect(await focused(page)).toBe(name);
        await page.keyboard.press("Space");
        await settled(page);
        expect([await tick(name).getAttribute("aria-checked"), await focused(page)]).toEqual(["true", name]);
        await page.keyboard.press("ArrowDown");
      }
      const row = await page.getByRole("menuitem", { name: "Zustand" }).evaluate((element) => {
        const [name, value] = [element.querySelector(".k2-mi-label")!, element.querySelector(".k2-mi-meta")!];
        return {
          whole: name.clientWidth > 0 && name.scrollWidth <= name.clientWidth,
          shortened: value.scrollWidth > value.clientWidth,
          wider: element.scrollWidth - element.clientWidth,
        };
      });
      expect(row).toEqual({ whole: true, shortened: true, wider: 0 });
    }));
