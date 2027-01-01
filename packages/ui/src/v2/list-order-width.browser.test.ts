import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-list-order.client";

// The buttons of `ListOrder` kept room for their longest value, so beside a short word a gap stayed empty.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-list-order.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page) => Promise<void>, hash = "") => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    const html = `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`;
    await page.route("http://order.test/", (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`http://order.test/${hash}`);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** The room of each button's words beyond the words it shows. */
const spare = (page: Page) =>
  page.locator(".k2-order .k2-btn-label").evaluateAll((labels) =>
    labels.map((label) => {
      const words = document.createRange();
      words.selectNodeContents(label);
      return Math.round(label.getBoundingClientRect().width - words.getBoundingClientRect().width);
    }),
  );

test("the order and the grouping are as wide as the value they show", async () => {
  await withPage(async (page) => {
    expect(await spare(page)).toEqual([0, 0]);
    const width = () =>
      page
        .locator(".k2-order .k2-btn")
        .first()
        .evaluate((button) => button.getBoundingClientRect().width);
    await settled(page);
    const short = await width();
    await page.locator(".k2-order .k2-btn").first().click();
    await page.getByRole("menuitemradio", { name: /^Eingegangen am Lagerort ↑/ }).click();
    await settled(page);
    expect(await width()).toBeGreaterThan(short + 40);
    expect(await spare(page)).toEqual([0, 0]);
  });
});

test("in a filter bar a longer value opens no second line, and typing in the search moves nothing", async () => {
  await withPage(async (page) => {
    const boxes = () =>
      page.evaluate(() => {
        const box = (selector: string) => {
          const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
          return [x, y, width, height].map(Math.round).join(" ");
        };
        return { head: Math.round(document.querySelector('[data-slot="head"]')!.getBoundingClientRect().height), search: box("input") };
      });
    for (let width = 1024; width <= 1440; width += 32) {
      await page.setViewportSize({ width, height: 800 });
      const heads: number[] = [];
      for (const field of [undefined, "received"] as const) {
        await page.evaluate((field) => window.__k2Sort?.(field), field);
        await settled(page);
        heads.push((await boxes()).head);
      }
      expect({ width, heads: heads[1] }).toEqual({ width, heads: heads[0]! });
    }
    await page.locator("input").click();
    await settled(page);
    const before = await boxes();
    await page.keyboard.type("Stuhl aus Eiche");
    await settled(page);
    expect(await boxes()).toEqual(before);
  }, "#filtered");
});
