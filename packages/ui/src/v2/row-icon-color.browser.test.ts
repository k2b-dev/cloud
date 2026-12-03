import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-icon-color.client";
import { measureV2Layout } from "./testing";

// A row's symbol in a data colour (test/v2-row-icon-color.client.tsx): the symbol alone takes the colour, without a
// tile, at least 3:1 to the surface in light and in dark (also for a pale yellow); a symbol without a colour stays
// quiet, and a "colour" from data that is none leaves it quiet too.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-icon-color.client.tsx", "dom"), launchBrowser()]);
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

/** Per row: the symbol's colour, its contrast to the surface behind the row, and whether anything draws a tile. */
const symbols = (page: Page) =>
  page.evaluate(() => {
    const rgb = (value: string) => (value.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
    const luminance = ([r, g, b]: number[]) => {
      const channel = (c: number) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
    };
    const surface = getComputedStyle(document.querySelector(".k2-pane")!).backgroundColor;
    return [...document.querySelectorAll<HTMLElement>(".k2-list > .k2-row")].map((row) => {
      const lead = row.querySelector<HTMLElement>(".k2-row-lead")!;
      const icon = lead.querySelector<HTMLElement>(".k2-icon")!;
      const colour = getComputedStyle(icon).color;
      const [a, b] = [luminance(rgb(colour)), luminance(rgb(surface))];
      return {
        colour,
        contrast: Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100,
        tile:
          getComputedStyle(lead).backgroundColor !== "rgba(0, 0, 0, 0)" || getComputedStyle(icon).backgroundColor !== "rgba(0, 0, 0, 0)",
      };
    });
  });

for (const dark of [false, true])
  for (const width of [1440, 390])
    test(`${width} px, ${dark ? "dark" : "light"}: a coloured symbol stands 3:1 to the surface without a tile, others stay quiet`, async () => {
      await withPage(width, dark, async (page) => {
        const [green, violet, yellow, plain, broken] = await symbols(page);
        for (const coloured of [green!, violet!, yellow!]) {
          expect(coloured.tile).toBe(false);
          expect(coloured.contrast).toBeGreaterThanOrEqual(3);
        }
        // the colours stay apart and are none of the quiet symbol's
        expect(new Set([green!.colour, violet!.colour, yellow!.colour, plain!.colour]).size).toBe(4);
        // a colour that is none: quiet, as the plain symbol
        expect(broken!.colour).toBe(plain!.colour);
        expect(broken!.tile).toBe(false);
        expect((await measureV2Layout(page)).problems).toEqual([]);
      });
    });
