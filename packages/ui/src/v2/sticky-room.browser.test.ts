import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-sticky-room.client";

// A part of a sticky drawing that holds beside a long one (`Canvas sticky`, test/v2-sticky-room.client.tsx) takes
// `var(--k2-sticky-room)` as its most height: on a wide screen what its pane's column shows, so a banner of the shell
// above the page takes nothing off its end; the column keeps its height from its pane. On a phone the window scrolls.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// the drawing's own CSS, as an app writes it in its Canvas, and a shell banner of 80 px above the workspace
const testCss = `html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; flex-direction: column; }
  .zz-banner { flex: none; height: 80px; } #root > .k2-ws { flex: 1; min-height: 0; }
  .zz-grid { display: grid; grid-template-columns: minmax(0, 1fr) 280px; }
  .zz-members { margin: 0; padding: 0; } .zz-members > li { height: 40px; }
  .zz-details { position: sticky; top: 0; align-self: start; max-height: var(--k2-sticky-room); overflow-y: auto; }
  .zz-details > p { margin: 0; height: 40px; }`;

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-sticky-room.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, height: number, run: (page: Page) => Promise<void>, split = false) => {
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    if (split) await page.evaluate(() => Object.assign(window, { __k2StickySplit: true }));
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** Where the column shows its content, and where the details stand, also once the members scrolled far down. */
const read = (page: Page) =>
  page.evaluate(() => {
    const column = document.querySelector<HTMLElement>(".k2-canvas")!.closest<HTMLElement>(".k2-scroll")!;
    const details = document.querySelector<HTMLElement>(".zz-details")!;
    const box = (element: HTMLElement) => element.getBoundingClientRect();
    return {
      column: { top: Math.round(box(column).top), bottom: Math.round(box(column).bottom), height: column.clientHeight },
      details: {
        top: Math.round(box(details).top),
        bottom: Math.round(box(details).bottom),
        scrolls: details.scrollHeight > details.clientHeight,
      },
    };
  });

for (const height of [900, 600])
  test(`1440 × ${height}: details that hold beside long members end at the column's end, under a shell banner`, async () => {
    await withPage(1440, height, async (page) => {
      const start = await read(page);
      // the column keeps the height its pane gives it, never one of its content
      expect(start.column.height).toBeGreaterThan(200);
      await page.evaluate(() => document.querySelector(".k2-canvas")!.closest(".k2-scroll")!.scrollTo({ top: 1500 }));
      await settled(page);
      const scrolled = await read(page);
      // the details stand whole in what the column shows, and scroll on their own for the rest
      expect(scrolled.details.top).toBe(scrolled.column.top);
      expect(scrolled.details.bottom).toBeLessThanOrEqual(scrolled.column.bottom);
      expect(scrolled.details.bottom).toBeGreaterThanOrEqual(scrolled.column.bottom - 1);
      expect(scrolled.details.scrolls).toBe(true);
    });
  });

test("390: on a phone the details end at the column's end too, under the banner, once the members scrolled", async () => {
  await withPage(390, 844, async (page) => {
    const start = await read(page);
    expect(start.column.height).toBeGreaterThan(200);
    await page.evaluate(() => document.querySelector(".k2-canvas")!.closest(".k2-scroll")!.scrollTo({ top: 1500 }));
    await settled(page);
    const scrolled = await read(page);
    // the column scrolls itself: the details' lower end stands in sight, at its end
    expect(scrolled.details.bottom).toBeLessThanOrEqual(scrolled.column.bottom);
    expect(scrolled.details.bottom).toBeGreaterThanOrEqual(scrolled.column.bottom - 1);
    expect(scrolled.details.bottom).toBeLessThanOrEqual(844);
  });
});

test("900: in a split that wraps under a narrow window, the columns keep their heights and nothing lies over another", async () => {
  await withPage(
    900,
    700,
    async (page) => {
      const found = await page.evaluate(() => {
        const [record, info] = [...document.querySelectorAll<HTMLElement>(".k2-split > .k2-pane")];
        const one = record!.getBoundingClientRect();
        const two = info!.getBoundingClientRect();
        return { wrapped: two.top >= one.bottom - 1, recordHeight: Math.round(one.height), infoHeight: Math.round(two.height) };
      });
      expect(found.wrapped).toBe(true);
      // the record's column follows its content (80 members), the side pane stands under it
      expect(found.recordHeight).toBeGreaterThan(80 * 40);
      expect(found.infoHeight).toBeGreaterThan(0);
    },
    true,
  );
});
