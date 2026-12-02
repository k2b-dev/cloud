import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs } from "../../../test/browser";
import { visibleCount, visibleTexts } from "./visible";

// A list that keeps parts it does not draw, as a table keeps its phone rows or a month cell its rows for other heights:
// the helpers count and read only the drawn ones, in document order.

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("visibleCount and visibleTexts leave out parts without a box and hidden parts, and keep display: contents", async () => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  try {
    await page.setContent(
      [
        '<ul class="list">',
        '<li class="item">Eins</li>',
        '<li class="item" style="display: none">Zwei</li>',
        '<li class="item" style="visibility: hidden">Drei</li>',
        '<li class="item" style="display: contents"><span>Vier</span></li>',
        '<li class="item" hidden>Fünf</li>',
        '<li class="item">Sechs</li>',
        "</ul>",
        '<div style="display: none"><li class="item">Sieben</li></div>',
      ].join(""),
    );
    const items = page.locator(".item");
    expect(await items.count()).toBe(7);
    expect(await visibleCount(items)).toBe(3);
    expect(await visibleTexts(items)).toEqual(["Eins", "Vier", "Sechs"]);
  } finally {
    await page.close();
  }
});
