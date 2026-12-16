import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-detail-widen.client";

// `Workspace detailEmpty widen` (test/v2-detail-widen.client.tsx, a mailbox in small): while no detail is open the list
// takes the free width and its rows of three lines stand on one line of 44 px, their parts under each other from row to
// row; an open detail gives the list its own width and its rows of 72 px back, and the sidebar stays where it is. On the
// phone nothing of this applies. Runs in Chromium and in WebKit (TEST_BROWSER=webkit).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-detail-widen.client.tsx", "dom"), launchBrowser()]);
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

/** The list against the workspace's main column, and each row's height and the places of its parts. */
const measure = (page: Page) =>
  page.evaluate(() => {
    const round = (value: number) => Math.round(value);
    const list = document.querySelector<HTMLElement>('section[aria-label="Liste"]')!.getBoundingClientRect();
    const main = document.querySelector<HTMLElement>(".k2-split")!.getBoundingClientRect();
    const side = document.querySelector<HTMLElement>(".k2-ws-side");
    const rows = [...document.querySelectorAll<HTMLElement>(".k2-list > .k2-row")];
    const part = (row: HTMLElement, selector: string) => row.querySelector<HTMLElement>(`:scope > ${selector}`)?.getBoundingClientRect();
    return {
      widen: document.querySelector(".k2-split")!.hasAttribute("data-widen"),
      emptyPlace: document.querySelectorAll("[data-detail-empty]").length,
      listWidth: round(list.width),
      listToEnd: round(main.right - list.right),
      side: side && side.getClientRects().length > 0 ? round(side.getBoundingClientRect().width) : 0,
      heights: rows.map((row) => round(row.getBoundingClientRect().height)),
      // the vertical middles of the parts of each row: one value per row when they stand on one line
      lines: rows.map(
        (row) =>
          new Set(
            [".k2-row-l1", ".k2-row-l2", ".k2-row-l3", ".k2-row-time"].map((selector) => {
              const box = part(row, selector)!;
              return round(box.top + box.height / 2);
            }),
          ).size,
      ),
      // where line 2, line 3 and the time start in each row: the same in every row when they stand under each other
      columns: [".k2-row-l2", ".k2-row-l3", ".k2-row-time"].map(
        (selector) => new Set(rows.map((row) => round(part(row, selector)!.right))).size,
      ),
      // line 2 starts after the end of the title, line 3 after line 2
      order: rows.every((row) => part(row, ".k2-row-l1")!.right <= part(row, ".k2-row-l2")!.left + 0.5),
    };
  });

test("at 1440 px the list takes the reader's empty place and its rows stand on one line; an open reader brings both back", async () => {
  await withPage(1440, async (page) => {
    const wide = await measure(page);
    expect(wide.widen).toBe(true);
    expect(wide.emptyPlace).toBe(0);
    expect(wide.listToEnd).toBe(0);
    expect(wide.heights).toEqual([44, 44, 44, 44]);
    expect(wide.lines).toEqual([1, 1, 1, 1]);
    expect(wide.columns).toEqual([1, 1, 1]);
    expect(wide.order).toBe(true);
    const mail = page.locator(".k2-list > .k2-row").nth(2);
    await hoverInPlace(mail);
    await settled(page);
    const geometry = await mail.evaluate((row) => {
      const box = (selector: string) => row.querySelector(selector)!.getBoundingClientRect();
      const center = (selector: string) => {
        const rect = box(selector);
        return [rect.x + rect.width / 2, rect.y + rect.height / 2];
      };
      const marks = box(".k2-row-marks");
      const assignee = box(".k2-row-marks .k2-av");
      return {
        sender: center(".k2-row-lead .k2-av"),
        checkbox: center(".k2-row-lead .k2-mark"),
        clipped: assignee.top < marks.top || assignee.bottom > marks.bottom,
      };
    });
    expect(geometry.checkbox).toEqual(geometry.sender);
    expect(geometry.clipped).toBe(false);
    await page.evaluate(() => window.__k2Open?.());
    await settled(page);
    const open = await measure(page);
    expect(open.widen).toBe(false);
    expect(open.listWidth).toBe(432);
    expect(open.heights.every((height) => height >= 72)).toBe(true);
    // the sidebar is the same column with the reader open as without it
    expect(open.side).toBe(wide.side);
    expect(open.side).toBeGreaterThan(0);
    await page.evaluate(() => window.__k2Close?.());
    await settled(page);
    expect(await measure(page)).toEqual(wide);
  });
});

// The time column is as wide as a date of another year ("28. Sept. 2025"), so a time of today and such a date keep the
// parts of their rows under each other; only a longer time grows its own column. Its text stands whole inside the row,
// never under the row's end (#6215).
test("at 1440 px a date of another year keeps the wide form's columns, and a longer time stands whole", async () => {
  await withPage(1440, async (page) => {
    const before = await measure(page);
    const ends = (time: string) =>
      page.evaluate((value) => {
        const row = document.querySelector<HTMLElement>(".k2-list > .k2-row")!;
        const cell = row.querySelector<HTMLElement>(":scope > .k2-row-time")!;
        cell.textContent = value;
        const text = document.createRange();
        text.selectNodeContents(cell);
        const end = row.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(row).paddingRight);
        return {
          text: Math.round(text.getBoundingClientRect().right),
          time: Math.round(cell.getBoundingClientRect().right),
          end: Math.round(end),
        };
      }, time);
    const date = await ends("28. Sept. 2025");
    expect(date.text).toBeLessThanOrEqual(date.time);
    expect(date.time).toBeLessThanOrEqual(date.end);
    // the date row's parts stand under the other rows' parts, on its one line of 44 px
    expect(await measure(page)).toEqual(before);
    const longer = await ends("Mo., 30. Nov. 2027, 09:00");
    expect(longer.text).toBeLessThanOrEqual(longer.time);
    expect(longer.time).toBeLessThanOrEqual(longer.end);
    expect((await measure(page)).heights).toEqual(before.heights);
  });
});

test("on the phone the list is the page as before: rows of 72 px, nothing of the wide form", async () => {
  await withPage(390, async (page) => {
    const phone = await measure(page);
    expect(phone.heights.every((height) => height >= 72)).toBe(true);
    expect(phone.listToEnd).toBe(0);
  });
});
