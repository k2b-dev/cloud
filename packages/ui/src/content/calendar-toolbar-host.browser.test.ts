import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";

const css =
  readFileSync(resolve(import.meta.dir, "../../dist/styles.css"), "utf8") + readFileSync(resolve(import.meta.dir, "../v2/v2.css"), "utf8");
let browser: Browser;
let script: string;
beforeAll(async () => {
  [browser, script] = await Promise.all([launchBrowser(), bundleV2Entry("calendar-toolbar-host.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

// Freeze Date alone: the calendar's scroll animations and frame clock must keep running.
const pinPageClock = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now();
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset;
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

for (const width of [390, 1024, 1440])
  test(`${width}: a host keeps the live week label, compact filters and shortcuts without shifting`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const errors = pageErrors(page);
    try {
      await page.goto("about:blank");
      await page.setContent(
        `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="k2b-ui" style="margin:0"><div id="root"></div></body></html>`,
      );
      await page.evaluate(pinPageClock, Date.parse("2026-12-01T10:00:00Z"));
      await page.addScriptTag({ content: script });
      const week = page.locator("[data-week]");
      await week.waitFor();
      await page.waitForFunction(
        () => document.querySelector("[data-week]")?.textContent === document.querySelector(".k2b-calendar-week__corner")?.textContent,
      );
      expect(await week.textContent()).toBe("W 53");
      await settled(page);
      const before = (await week.boundingBox())!.x;
      const end = page.getByRole("button", { name: "Week", exact: true });
      const endBefore = (await end.boundingBox())!;
      await end.click();
      await settled(page);
      expect(await end.boundingBox()).toEqual(endBefore);
      // The phone pages three days, the desktop a week. Include the longest title across New Year in either form.
      for (let step = 0; step < 3 && (await week.textContent()) !== "W 1"; step++) {
        await page.getByRole("button", { name: "Next", exact: true }).click();
        await settled(page);
        expect(Math.abs((await week.boundingBox())!.x - before)).toBeLessThanOrEqual(1);
      }
      expect(await week.textContent()).toBe("W 1");
      expect(await week.textContent()).toBe(await page.locator(".k2b-calendar-week__corner").textContent());
      await settled(page);
      expect(Math.abs((await week.boundingBox())!.x - before)).toBeLessThanOrEqual(1);
      expect(await page.locator(".k2b-calendar-header__shortcuts").count()).toBe(0);
      const menu = page.getByRole("button", { name: "Page menu", exact: true });
      await menu.click();
      await settled(page);
      await page.getByRole("menuitem", { name: "Keyboard shortcuts", exact: true }).click();
      await page.getByRole("dialog", { name: "Keyboard shortcuts", exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Page menu");
      if (width === 390) {
        const filter = page.getByRole("button", { name: "Filter", exact: true });
        expect(await filter.getAttribute("data-icon-only")).toBe("");
        await end.focus();
        await page.keyboard.press("Tab");
        expect(await filter.evaluate((button) => button === document.activeElement)).toBe(true);
        await filter.click();
        await page.getByRole("dialog").waitFor();
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

test("the toolbar follows the shared phone condition at fractional viewport widths", async () => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 900 }, reducedMotion: "reduce" });
  try {
    await page.setContent('<iframe title="Calendar host" style="border:0;height:900px"></iframe>');
    const host = page.locator("iframe");
    const frame = page.frames().find((candidate) => candidate !== page.mainFrame())!;
    for (const width of [767, 767.5, 767.99, 768]) {
      await host.evaluate((element, value) => (element.style.width = `${value}px`), width);
      await frame.setContent(
        `<!doctype html><html lang="en"><head><style>${css}</style></head><body class="k2b-ui" style="margin:0"><div id="root"></div></body></html>`,
      );
      await frame.evaluate(pinPageClock, Date.parse("2026-12-01T10:00:00Z"));
      await frame.addScriptTag({ content: script });
      await frame.locator("[data-week]").waitFor();
      const desktop = await frame.evaluate(() => matchMedia("(min-width: 768px)").matches);
      const filter = frame.getByRole("button", { name: "Filter", exact: true });
      if (desktop) expect(await filter.count()).toBe(0);
      else {
        await filter.waitFor();
        expect(await filter.getAttribute("data-icon-only")).toBe("");
      }
    }
  } finally {
    await page.close();
  }
}, 60_000);
