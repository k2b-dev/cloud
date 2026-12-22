import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-tile-deeds.client";
import { measureV2Layout } from "./testing";

// Tiles with their own deeds (test/v2-tile-deeds.client.tsx): a copy button and a "…" at the end of each tile, named
// for their tile, inside its 44 px; the name gives way before them; the "…" opens the tile's deeds, and a tile that
// opens a page keeps opening it by its name.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-tile-deeds.client.tsx", "dom"), launchBrowser()]);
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

for (const width of [1440, 1024, 390])
  test(`${width} px: each tile carries its copy button and its "…" at its end, inside its 44 px`, async () => {
    await withPage(width, async (page) => {
      const tiles = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2-tiles:not([data-variant]) > .k2-tile")].map((tile) => {
          const box = tile.getBoundingClientRect();
          const end = tile.querySelector<HTMLElement>(".k2-tile-end")!.getBoundingClientRect();
          const name = tile.querySelector<HTMLElement>(".k2-tile-name")!.getBoundingClientRect();
          return {
            height: Math.round(box.height),
            inside: end.right <= box.right + 1 && end.left >= box.left,
            beforeEnd: name.right <= end.left + 1,
          };
        }),
      );
      expect(tiles).toEqual([
        { height: 44, inside: true, beforeEnd: true },
        { height: 44, inside: true, beforeEnd: true },
        { height: 44, inside: true, beforeEnd: true },
      ]);
      expect(await page.getByRole("button", { name: /Adresse von Prüfen/ }).count()).toBe(1);
      await page.getByRole("button", { name: "Weitere Aktionen: Prüfen" }).click();
      await page.getByRole("menuitem", { name: "Umbenennen" }).click();
      expect(await page.evaluate(() => window.__k2TilePressed)).toEqual(["rename Prüfen"]);
      // the first tile still opens its page by its name
      expect(await page.getByRole("link", { name: "Umwandeln" }).getAttribute("href")).toBe("#convert");
      await settled(page);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);

test("media shortcuts keep their own link, pressed and disabled states above an onOpen button", () =>
  withPage(390, async (page) => {
    const pictures = page.getByRole("list", { name: "Bilder" });
    const details = pictures.getByRole("link", { name: "Details zum Hof" });
    expect(await details.getAttribute("href")).toBe("#hof");
    await details.click();
    expect(new URL(page.url()).hash).toBe("#hof");
    const pin = pictures.getByRole("button", { name: "Halle anheften" });
    expect(await pin.getAttribute("aria-pressed")).toBe("false");
    await pin.press("Space");
    expect(await pin.getAttribute("aria-pressed")).toBe("true");
    expect(await pin.evaluate((element) => element === document.activeElement)).toBe(true);
    const disabled = pictures.getByRole("button", { name: "Lager anheften" });
    expect(await disabled.isDisabled()).toBe(true);
    await settled(page);
    const box = (await disabled.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    expect(await page.evaluate(() => window.__k2TilePressed)).toEqual([]);
    await pictures.getByRole("button", { name: "Lager", exact: true }).click();
    expect(await page.evaluate(() => window.__k2TilePressed)).toEqual(["Lager"]);
  }));
