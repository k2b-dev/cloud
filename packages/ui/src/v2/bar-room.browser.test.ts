import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type { BarRoomScene } from "../../test/v2-bar-room.client";
import { bundleV2Entry } from "../../test/v2-bundle";

// Whenever a floating bar shows over a column (what is chosen, unsaved changes, the actions on one thing, an app's own
// floating toolbar), the column scrolls far enough that its last row stands whole above the bar, and the bar's coming
// moves nothing that is in sight (Valentin 03.12.: "immer wenn es eine toolbar gibt ... dann sollte die seite hoch genug
// wegscrollen").
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-bar-room.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, scene: BarRoomScene, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 700 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate((scene) => {
      window.__barRoom = scene;
    }, scene);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Every row's place in the window, while nothing is scrolled. */
const places = (page: Page) =>
  page.locator(".k2-list[aria-label='Einträge'] > .k2-row").evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().top));

const bars = ".k2-selbar[data-on], .k2-unsaved, .k2-actionbar, .k2-floatbar";

test("a save bar shared by nested columns keeps the seam full height and the last row above the bar", async () => {
  await withPage(1440, { bar: "unsaved", place: "nested" }, async (page) => {
    await page.evaluate(() => window.__barShown(false));
    await settled(page);
    const without = await places(page);
    const seamWithout = await page.locator(".k2-seam").first().boundingBox();
    await page.evaluate(() => window.__barShown(true));
    await settled(page);
    expect(await places(page)).toEqual(without);
    expect(await page.locator(".k2-seam").first().boundingBox()).toEqual(seamWithout);
    const geometry = await page.evaluate(() => {
      const split = document.querySelector(".k2-split")!;
      const list = split.querySelector<HTMLElement>(".k2-pane > .k2-scroll")!;
      list.scrollTop = list.scrollHeight;
      return {
        seam: split.querySelector(".k2-seam")!.getBoundingClientRect().bottom,
        workspace: split.closest(".k2-ws-main")!.getBoundingClientRect().bottom,
        last: list.querySelector(".k2-row:last-child")!.getBoundingClientRect().bottom,
        bar: document.querySelector(".k2-unsaved")!.getBoundingClientRect().top,
      };
    });
    expect(geometry.seam).toBeCloseTo(geometry.workspace, 1);
    expect(geometry.last).toBeLessThanOrEqual(geometry.bar);
  });
});

test("a field after a nested split keeps its own clearance when the save bar appears", async () => {
  await withPage(1440, { bar: "unsaved", place: "nested", trailing: true }, async (page) => {
    await page.evaluate(() => window.__barShown(false));
    await settled(page);
    const without = await places(page);
    await page.evaluate(() => window.__barShown(true));
    await settled(page);
    expect(await places(page)).toEqual(without);
    const geometry = await page.evaluate(() => {
      for (const element of [document.scrollingElement!, ...document.querySelectorAll<HTMLElement>("*")])
        if (element.scrollHeight > element.clientHeight) element.scrollTop = element.scrollHeight;
      return {
        last: document.querySelector(".k2-field input")!.getBoundingClientRect().bottom,
        bar: document.querySelector(".k2-unsaved")!.getBoundingClientRect().top,
      };
    });
    expect(geometry.last).toBeLessThanOrEqual(geometry.bar);
  });
});

for (const width of [1440, 390])
  for (const bar of ["selection", "unsaved", "action", "float"] as const)
    for (const place of ["pane", "split", "canvas"] as const)
      test(`${width}: scrolled to the end, the last row stands above the ${bar} bar in a ${place}`, async () => {
        await withPage(width, { bar, place }, async (page) => {
          // the bar's coming moves no row in sight
          await page.evaluate(() => window.__barShown(false));
          await settled(page);
          const without = await places(page);
          await page.evaluate(() => window.__barShown(true));
          await settled(page);
          expect(await places(page)).toEqual(without);
          // every column that scrolls, and the page, to its end
          const found = await page.evaluate((bars) => {
            for (const element of [document.scrollingElement!, ...document.querySelectorAll<HTMLElement>("*")])
              if (element.scrollHeight > element.clientHeight) element.scrollTop = element.scrollHeight;
            const rows = document.querySelectorAll(".k2-list[aria-label='Einträge'] > .k2-row");
            const last = rows[rows.length - 1]!.getBoundingClientRect();
            const shown = [...document.querySelectorAll<HTMLElement>(bars)].filter((bar) => bar.getClientRects().length > 0);
            return { last: last.bottom, bar: shown[0]?.getBoundingClientRect().top ?? null, window: innerHeight };
          }, bars);
          console.info("bar room", width, bar, place, JSON.stringify(found));
          expect(found.bar).not.toBeNull();
          expect(found.last).toBeLessThanOrEqual(found.bar! + 0.5);
          expect(found.last).toBeLessThanOrEqual(found.window);
        });
      });
