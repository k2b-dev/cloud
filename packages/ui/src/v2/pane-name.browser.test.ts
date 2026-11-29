import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-pane-name.client";
import { measureV2Layout } from "./testing";

// The name of an open task in its pane's head (test/v2-pane-name.client.tsx): "4 von 12" while the task's own head is
// in sight, the task's name in the same place once that head scrolled away, and back again; the head keeps its height
// and its line, and only the shown words are there for assistive technology.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-pane-name.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 700 } });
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

/** What the head shows in the name's place, the head's box and its line. */
const head = (page: Page) =>
  page.evaluate(() => {
    const place = document.querySelector<HTMLElement>(".k2-pane-name")!;
    const shown = [...place.children].filter((part) => getComputedStyle(part).visibility === "visible").map((part) => part.textContent);
    const bar = place.closest<HTMLElement>("[data-slot='head']")!.firstElementChild!.getBoundingClientRect();
    const box = place.getBoundingClientRect();
    return { shown, bar: [Math.round(bar.top), Math.round(bar.height)], place: [Math.round(box.left), Math.round(box.width)] };
  });

const scroll = (page: Page, top: number) =>
  page.evaluate((to) => {
    const scroller = document.querySelector<HTMLElement>(".k2-pane[data-detail] > .k2-scroll")!;
    scroller.scrollTop = to;
  }, top);

for (const width of [1440, 1024, 390])
  test(`${width} px: the head shows the position, then the task's name once its own head scrolled away, and back`, async () => {
    await withPage(width, async (page) => {
      const top = await head(page);
      expect(top.shown).toEqual(["4 von 12"]);
      expect((await measureV2Layout(page)).problems).toEqual([]);

      await scroll(page, 400);
      await page.waitForFunction(() => document.querySelector(".k2-pane-name")?.hasAttribute("data-away"));
      const down = await head(page);
      expect(down.shown).toEqual(["Agenda für den Partnertag entwerfen und mit allen Partnern abstimmen"]);
      // nothing moves: the head keeps its place and height, the name its place
      expect(down.bar).toEqual(top.bar);
      expect(down.place).toEqual(top.place);
      expect((await measureV2Layout(page)).problems).toEqual([]);

      await scroll(page, 0);
      await page.waitForFunction(() => !document.querySelector(".k2-pane-name")?.hasAttribute("data-away"));
      expect((await head(page)).shown).toEqual(["4 von 12"]);
    });
  }, 20_000);

test("assistive technology finds only the words the place shows", async () => {
  await withPage(1440, async (page) => {
    const bar = page.locator("[data-slot='head']").last();
    await expect(bar.getByText("4 von 12").isVisible()).resolves.toBe(true);
    await expect(bar.getByText("Agenda für den Partnertag entwerfen und mit allen Partnern abstimmen").isVisible()).resolves.toBe(false);
    await scroll(page, 400);
    await page.waitForFunction(() => document.querySelector(".k2-pane-name")?.hasAttribute("data-away"));
    await expect(bar.getByText("4 von 12").isVisible()).resolves.toBe(false);
  });
});
