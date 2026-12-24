import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled, waitInPage } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-touch-hover.client";

// A touch browser keeps `:hover` on the part it tapped last, until the next tap elsewhere (#5072: a tapped entry looked
// chosen). So hover paint shows under a pointer that hovers alone: after a tap every part of the page looks as before
// it, and a mouse still sees every part answer. That every `:hover` rule stands in that query, v2-css.test.ts checks.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-touch-hover.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const parts = {
  "a secondary button": (page: Page) => page.getByRole("button", { name: "Secondary" }),
  "a ghost button": (page: Page) => page.getByRole("button", { name: "Ghost" }),
  "an action of a notice": (page: Page) => page.getByRole("button", { name: "Look again" }),
  "the framed action of a notice": (page: Page) => page.getByRole("button", { name: "Order now" }),
  "a chip's remove button": (page: Page) => page.getByRole("button", { name: "Remove Ada" }),
  "a link": (page: Page) => page.getByRole("link", { name: "Link" }),
  "a disclosure": (page: Page) => page.getByRole("button", { name: "Disclosure" }),
  "a card": (page: Page) => page.locator('.k2-tiles[data-variant="card"] > .k2-tile'),
  "a picture": (page: Page) => page.locator('.k2-tiles[data-variant="media"] > .k2-tile .k2-tile-title'),
  "a head that sorts": (page: Page) => page.locator(".k2-th-sort"),
};

/** What every element of the page shows, with its `::before` and `::after`. */
const paint = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("#root *")].flatMap((element, index) =>
      ["", "::before", "::after"].map((pseudo) => {
        const style = getComputedStyle(element, pseudo || null);
        const shown = [
          style.backgroundColor,
          style.borderColor,
          style.color,
          style.boxShadow,
          style.opacity,
          style.filter,
          style.textDecoration,
        ];
        return `${index} ${element.className}${pseudo}: ${shown.join(" | ")}`;
      }),
    ),
  );

for (const touch of [true, false])
  test(`${touch ? "a tap leaves nothing behind" : "a mouse still sees every part answer"}`, async () => {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
      hasTouch: touch,
      isMobile: touch,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(5000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      );
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Mounted === true);
      await settled(page);
      expect(await page.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches)).toBe(!touch);
      const resting = await paint(page);
      for (const [name, part] of Object.entries(parts)) {
        await (touch ? part(page).tap() : part(page).hover());
        // Chromium shows the press (`:active`) of a tap for about 150 ms, which is its answer and ends by itself
        await waitInPage(page, `the press on ${name} ends`, () => document.querySelector(":active") === null);
        await settled(page);
        const now = await paint(page);
        const changed = now.filter((line, index) => line !== resting[index]);
        // the finger is gone, and the browser still says the part is under it: without that, the test would prove nothing
        expect({ name, hovered: await part(page).evaluate((element) => element.matches(":hover")) }).toEqual({ name, hovered: true });
        if (touch) expect({ name, changed }).toEqual({ name, changed: [] });
        else expect({ name, answers: changed.length > 0 }).toEqual({ name, answers: true });
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
