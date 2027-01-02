import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let bundle: string;
beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-popover-trigger.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  test(`${width}: a button of the page opens the panel with its first press, names it, and has the focus back`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 }, isMobile: width === 390, hasTouch: width === 390 });
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="k2-ui"><p id="text" style="margin-left:${width === 1440 ? 900 : 0}px"><button>3 links</button> <button>5 files</button></p><button id="anew">Draw anew</button><div id="root"></div></body></html>`,
      );
      await page.addScriptTag({ content: bundle });
      const links = page.getByRole("button", { name: "3 links" });
      const panel = page.locator('[data-k2-part="Popover"]');
      await links.click();
      await panel.waitFor();
      await settled(page);
      // the panel draws no button of its own, is named, and takes the width it was given
      expect(await page.locator("button").count()).toBe(3 + (await panel.locator("button").count()));
      expect(await links.getAttribute("aria-expanded")).toBe("true");
      expect(await page.getByRole("dialog", { name: "Links" }).count()).toBe(1);
      // the panel stands at the end of the page, not in what the page draws: there each opening styled all of it again
      expect(await panel.evaluate((element) => document.getElementById("root")!.contains(element))).toBe(false);
      if (width === 1440) {
        // past the middle of the page it still opens to the right, where it has room
        const box = (await panel.boundingBox())!;
        expect([box.width, Math.round(box.x - (await links.boundingBox())!.x)]).toEqual([340, 0]);
      }
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      expect(await links.evaluate((element) => element === document.activeElement)).toBe(true);
      expect(await links.getAttribute("aria-expanded")).toBe("false");

      // the same button drawn anew works like the old one
      await page.getByRole("button", { name: "Draw anew" }).click();
      const drawn = page.getByRole("button", { name: "4 links" });
      await drawn.focus();
      await page.keyboard.press("Enter");
      await panel.waitFor();
      // drawn anew under the open panel, it still says what it opened and has the focus back
      await page.evaluate(() => document.dispatchEvent(new Event("draw-anew")));
      expect(await panel.count()).toBe(1);
      expect(await drawn.getAttribute("aria-expanded")).toBe("true");
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      expect(await drawn.evaluate((element) => element === document.activeElement)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
