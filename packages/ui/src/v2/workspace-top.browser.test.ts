import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-workspace-top.client";

// `Workspace top` (test/v2-workspace-top.client.tsx): the page as a whole across every column. It spans a list and its
// open detail, keeps its place and height when the detail opens or closes, and on the phone scrolls away with the
// list and gives way while a detail is the page.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-workspace-top.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
}, 20_000);

const withPage = async (width: number, start: boolean, run: (page: Page) => Promise<void>, side = false) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate(
      ([open, nav]) => {
        Reflect.set(window, "__k2Start", open);
        Reflect.set(window, "__k2Side", nav);
      },
      [start, side] as const,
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

/** The boxes of the top, the main column, the list and the detail (null where there is none or it is hidden). */
const boxes = (page: Page) =>
  page.evaluate(() => {
    const box = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
      return width === 0 && height === 0 ? null : { left, right, top, bottom, width, height };
    };
    return {
      top: box('.k2-ws-main > [data-slot="top"]'),
      main: box(".k2-ws-main"),
      list: box(".k2-split > .k2-pane:not([data-detail])"),
      detail: box(".k2-split > .k2-pane[data-detail]"),
    };
  });

test("at 1440 the top spans the list and its open detail, and keeps its place and height when the detail opens and closes", async () => {
  await withPage(1440, false, async (page) => {
    const closed = await boxes(page);
    expect(closed.top).not.toBeNull();
    // across the whole main column, above the list
    expect(closed.top!.left).toBe(closed.main!.left);
    expect(closed.top!.right).toBe(closed.main!.right);
    expect(closed.list!.top).toBeGreaterThanOrEqual(closed.top!.bottom);
    await page.evaluate(() => window.__k2Detail?.(true));
    await settled(page);
    const opened = await boxes(page);
    expect(opened.detail).not.toBeNull();
    // the same box: nothing above the columns moves when the detail opens
    expect(opened.top).toEqual(closed.top);
    // it stands over the list and the detail alike
    expect(opened.top!.left).toBeLessThanOrEqual(opened.list!.left);
    expect(opened.top!.right).toBeGreaterThanOrEqual(opened.detail!.right);
    expect(opened.detail!.top).toBeGreaterThanOrEqual(opened.top!.bottom);
    await page.evaluate(() => window.__k2Detail?.(false));
    await settled(page);
    expect((await boxes(page)).top).toEqual(closed.top);
  });
}, 20_000);

test("a page that comes with an open detail draws the top across both from its first frame", async () => {
  await withPage(1024, true, async (page) => {
    const found = await boxes(page);
    expect(found.top!.left).toBe(found.main!.left);
    expect(found.top!.right).toBe(found.main!.right);
    expect(found.detail!.top).toBeGreaterThanOrEqual(found.top!.bottom);
  });
}, 20_000);

test("on the phone the top scrolls away with the list, and gives way while a detail is the page", async () => {
  await withPage(390, false, async (page) => {
    const before = await boxes(page);
    expect(before.top).not.toBeNull();
    // the main column is the page's scroll: scrolling it moves the top up with the list
    await page.evaluate(() => document.querySelector(".k2-ws-main")!.scrollBy(0, 200));
    await page.waitForFunction(() => document.querySelector(".k2-ws-main")!.scrollTop >= 199);
    const after = await boxes(page);
    expect(after.top!.top).toBeLessThan(before.top!.top - 150);
    await page.evaluate(() => window.__k2Detail?.(true));
    await settled(page);
    const open = await boxes(page);
    expect(open.top).toBeNull();
    expect(open.detail).not.toBeNull();
  });
}, 20_000);

test("with the sidebar as a drawer its button stands on the top's first line, and the top's words start past it", async () => {
  await withPage(
    1060,
    true,
    async (page) => {
      // a desktop window whose workspace is narrower than the room the sidebar needs beside the columns
      await page.addStyleTag({ content: "#root { right: auto; width: 900px; }" });
      await settled(page);
      const found = await page.evaluate(() => {
        const box = (element: Element | null) => element?.getBoundingClientRect() ?? null;
        const toggle = box(document.querySelector(".k2-ws-toggle"));
        const top = box(document.querySelector('.k2-ws-main > [data-slot="top"]'));
        // where the words themselves start, not their box
        const text = document.querySelector('.k2-ws-main > [data-slot="top"] .k2-text')?.firstChild;
        const range = document.createRange();
        if (text) range.selectNodeContents(text);
        const words = text ? range.getBoundingClientRect() : null;
        const main = box(document.querySelector(".k2-ws-main"));
        return { toggle, top, words, main };
      });
      expect(found.toggle!.width).toBeGreaterThan(0);
      // no row only for the button: the top starts where the main column starts
      expect(found.top!.top).toBe(found.main!.top);
      expect(found.toggle!.bottom).toBeLessThanOrEqual(found.top!.bottom);
      // the top's words stand past the button
      expect(found.words!.left).toBeGreaterThanOrEqual(found.toggle!.right);
    },
    true,
  );
}, 20_000);
