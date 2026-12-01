import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";

const css = readFileSync(new URL("./v2.css", import.meta.url), "utf8");
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

// CSS fixtures mirror the styled parts, without handlers that would remove them on activation. A real Menu's
// submenu and Cloud's V2WorkspaceNavigation are covered in menus and mobile-navigation.browser.test.ts.
const surfaces = [
  ['<div class="k2-fed-bounds" role="menu"><button class="k2-mi" role="menuitem">Menu entry</button></div>', ".k2-mi"],
  ['<div class="k2-tiles" data-variant="card"><button class="k2-tile" data-open>Card</button></div>', ".k2-tile"],
  ['<div class="k2-tiles" data-variant="media"><button class="k2-tile" data-open>Media</button></div>', ".k2-tile"],
  ['<button class="k2-disc-head">Disclosure</button>', ".k2-disc-head"],
  ['<button class="k2-chip-x">Remove chip</button>', ".k2-chip-x"],
  ['<button class="k2-cal-day">12</button>', ".k2-cal-day"],
  ['<button class="k2-emoji-cell">🙂</button>', ".k2-emoji-cell"],
  ['<button class="k2-opt" role="option">Lookup option</button>', ".k2-opt"],
  ['<button class="k2-board-go">Open board tile</button>', ".k2-board-go"],
] as const;

for (const touch of [true, false])
  test(`v2 surfaces: ${touch ? "touch release restores the resting paint" : "a mouse still gets hover paint"}`, async () => {
    const page = await browser.newPage({ viewport: { width: touch ? 390 : 1440, height: 900 }, hasTouch: touch, isMobile: touch });
    try {
      for (const [markup, selector] of surfaces) {
        await page.setContent(
          '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">' +
            `<style>${css}</style></head><body class="k2-ui">${markup}</body></html>`,
        );
        const target = page.locator(selector);
        const paint = () =>
          target.evaluate((element) => {
            const style = getComputedStyle(element);
            return { background: style.backgroundColor, border: style.borderColor, color: style.color, shadow: style.boxShadow };
          });
        const resting = await paint();
        await (touch ? target.tap() : target.hover());
        await settled(page);
        if (touch) expect({ selector, paint: await paint() }).toEqual({ selector, paint: resting });
        else expect({ selector, paint: await paint() }).not.toEqual({ selector, paint: resting });
        await page.mouse.move(0, 899);
      }
    } finally {
      await page.close();
    }
  }, 30_000);

test("the filter menu keeps its keyboard focus fill and ring", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 900 }, hasTouch: true, isMobile: true });
  try {
    await page.setContent(`<style>${css}</style><div class="k2-ui">${surfaces[0][0]}</div>`);
    const item = page.getByRole("menuitem");
    const resting = await item.evaluate((element) => getComputedStyle(element).backgroundColor);
    await page.keyboard.press("Tab");
    expect(await item.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
    expect(await item.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(resting);
    expect(await item.evaluate((element) => getComputedStyle(element).boxShadow)).not.toBe("none");
  } finally {
    await page.close();
  }
});
