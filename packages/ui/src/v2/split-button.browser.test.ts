import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-split-button.client";
import { measureV2Layout } from "./testing";

// A split button as the page's main action (test/v2-split-button.client.tsx): on a wide screen the main way and the
// chevron of its menu stand joined, one Tab stop each, the main one pressed directly, the chevron opening the other ways
// by pointer and keyboard; on the phone the floating button stands for the main way and the head keeps the other ways
// behind a "…" of their own.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-split-button.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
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

const pressed = (page: Page) => page.evaluate(() => window.__k2SplitPressed);
const head = (page: Page) => page.locator("[data-slot='head']");

for (const width of [1440, 1024])
  test(`${width} px: the main way and its chevron stand joined, and each is pressed on its own`, async () => {
    await withPage(width, async (page) => {
      const main = head(page).getByRole("button", { name: "Neue Aufgabe", exact: true });
      const more = head(page).getByRole("button", { name: "Weitere Arten anlegen", exact: true });
      // one button each; the phone's "…" stays away
      expect(await more.count()).toBe(1);
      const shape = await page.locator(".k2-split-btn").evaluate((split) => {
        const [first, second] = [...split.querySelectorAll<HTMLElement>(":scope > .k2-btn")].filter(
          (button) => getComputedStyle(button).display !== "none",
        );
        const a = first!.getBoundingClientRect();
        const b = second!.getBoundingClientRect();
        const style = (element: HTMLElement) => getComputedStyle(element);
        return {
          // its own class: no rule of Pane.Split (`.k2-split`, which clips) reaches it, so focus rings stay whole
          overflow: getComputedStyle(split).overflow,
          shown: split.querySelectorAll(":scope > .k2-btn").length,
          gap: Math.round(b.left - a.right),
          sameRow: Math.round(a.top) === Math.round(b.top) && Math.round(a.height) === Math.round(b.height),
          inner: [style(first!).borderTopRightRadius, style(second!).borderTopLeftRadius],
          outer: [style(first!).borderTopLeftRadius, style(second!).borderTopRightRadius].every((radius) => radius !== "0px"),
        };
      });
      expect(shape).toEqual({ overflow: "visible", shown: 3, gap: 1, sameRow: true, inner: ["0px", "0px"], outer: true });

      await main.click();
      expect(await pressed(page)).toEqual(["aufgabe"]);
      // two Tab stops: the main way, then its menu
      await main.focus();
      await page.keyboard.press("Tab");
      expect(await more.evaluate((button) => button === document.activeElement)).toBe(true);
      // The 3 px ring reaches past the 1 px seam. The adjacent button must not paint over it.
      const focus = () =>
        page.locator(".k2-split-btn").evaluate((split) => {
          const halves = [...split.querySelectorAll(":scope > .k2-btn")].filter((button) => button.getClientRects().length);
          const active = halves.find((button) => button.matches(":focus-visible"))!;
          const other = halves.find((button) => button !== active)!;
          const layer = (button: Element) => Number(getComputedStyle(button).zIndex) || 0;
          return [
            getComputedStyle(active).boxShadow !== "none",
            getComputedStyle(other).boxShadow === "none",
            layer(active) > layer(other),
          ];
        });
      await settled(page);
      expect(await focus()).toEqual([true, true, true]);
      await page.keyboard.press("Shift+Tab");
      await settled(page);
      expect(await focus()).toEqual([true, true, true]);
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await page.getByRole("menuitem", { name: "Neuer Termin" }).waitFor();
      await page.keyboard.press("Enter");
      await settled(page);
      expect(await pressed(page)).toEqual(["aufgabe", "termin"]);
      await more.click();
      await page.getByRole("menuitem", { name: "Messe-Checkliste" }).click();
      expect(await pressed(page)).toEqual(["aufgabe", "termin", "vorlage"]);
      await settled(page);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);

test("390 px: the floating button is the main way, and the head keeps the other ways behind a …", async () => {
  await withPage(390, async (page) => {
    expect(await head(page).getByRole("button", { name: "Neue Aufgabe", exact: true }).count()).toBe(0);
    const more = head(page).getByRole("button", { name: "Weitere Arten anlegen", exact: true });
    expect(await more.count()).toBe(1);
    expect(await more.locator(".ti-dots").count()).toBe(1);
    await page.locator(".k2-fab").click();
    expect(await pressed(page)).toEqual(["fab"]);
    await more.click();
    await page.getByRole("menuitem", { name: "Neuer Termin" }).click();
    expect(await pressed(page)).toEqual(["fab", "termin"]);
    await settled(page);
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
}, 20_000);
