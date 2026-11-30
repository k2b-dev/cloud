import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-button-small.client";
import { describeV2Page, measureV2Layout } from "./testing";

// The controls of a bar in a ported head (test/v2-button-small.client.tsx): a plain v2 Bar in the port's markup makes them
// 28 px as everywhere; with a touch screen each has a hit area of 44 px, without growing or moving anything beside it.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-button-small.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (width: number, touch: boolean) => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: touch, isMobile: touch });
  page.setDefaultTimeout(2000);
  await page.setContent(
    `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
  );
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__k2Mounted === true);
  await settled(page);
  return page;
};

const sizes = (page: Page) =>
  page.evaluate(() =>
    // the buttons in sight: the bar's own "…" waits hidden in the markup until a button folds (#4697)
    [...document.querySelectorAll<HTMLElement>("[data-port] .k2-bar .k2-btn")]
      .filter((button) => button.checkVisibility())
      .map((button) => {
        const box = button.getBoundingClientRect();
        const hit = getComputedStyle(button, "::after");
        return {
          name: button.getAttribute("aria-label") ?? button.textContent?.trim(),
          box: `${Math.round(box.width)}x${Math.round(box.height)}`,
          hit: hit.content === "none" ? null : `${hit.top} ${hit.bottom}`,
        };
      }),
  );

for (const width of [1440, 390])
  test(`at ${width} a bar in a ported head makes its buttons 28 px, a symbol alone square, and they act`, async () => {
    const page = await open(width, false);
    try {
      const found = await sizes(page);
      expect(found.map((one) => [one.name, one.box])).toEqual([
        ["Vorherige Aufgabe", "28x28"],
        ["Nächste Aufgabe", "28x28"],
        ["Freigeben", expect.stringMatching(/^\d+x28$/)],
        ["Weitere Aktionen", "28x28"],
      ]);
      // no hit area beyond the button where the pointer is fine
      expect(found.every((one) => one.hit === null)).toBe(true);
      await page.getByRole("button", { name: "Nächste Aufgabe" }).click();
      await page.getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: "Kopieren" }).click();
      expect(await page.evaluate(() => window.__k2Pressed)).toEqual(["down", "copy"]);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

test("on a touch screen a bar's small button keeps its 28 px and gives a finger 44 px around it", async () => {
  const page = await open(390, true);
  try {
    const found = await sizes(page);
    expect(found.map((one) => one.box)).toEqual(["28x28", "28x28", expect.stringMatching(/^\d+x28$/), "28x28"]);
    expect(found.map((one) => one.hit)).toEqual(found.map(() => "-8px -8px"));
    // a tap 6 px above the button, inside its hit area, presses it
    const box = (await page.getByRole("button", { name: "Vorherige Aufgabe" }).boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y - 6);
    expect(await page.evaluate(() => window.__k2Pressed)).toEqual(["up"]);
    // the empty hit area is no part of a label: nothing reads as cut (WebKit's touch screens failed this in #4767)
    expect((await measureV2Layout(page)).problems).toEqual([]);
    expect(await describeV2Page(page)).not.toContain("cuts its label");
  } finally {
    await page.close();
  }
});
