import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-status-row-line.client";
import { describeV2Page } from "./testing";

// A toolbar under a pane's head, in a row of its own, draws no line (test/v2-status-row-line.client.tsx): the head's
// line under its tabs parts the head, and the hint and the list follow without another line, as the approved Grids
// trash draws it. A status bar of tabs keeps the line under its tabs. Before, every bar in a pane's status kept the
// line every bar draws, so a second line stood under the toolbar. `describeV2` reports that line (pinned below by
// putting it back). `STATUS_LINE_SHOTS=<dir>` keeps pictures.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
const shots = process.env.STATUS_LINE_SHOTS;
const before =
  '.k2-ui :is([data-slot="status"] > .k2-bar, .k2-scroll > .k2-bar:first-child) { border-bottom: var(--k2-hairline) !important; }';

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-status-row-line.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (page: Page, hash = "") => {
  await page.route("http://status-line.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    });
  });
  await page.goto(`http://status-line.test/${hash}`);
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__k2Mounted === true);
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
};

/** The lines under the head's bar and under the status bar. */
const lines = (page: Page) =>
  page.evaluate(() => {
    const width = (selector: string) => {
      const element = document.querySelector(selector);
      return element ? getComputedStyle(element).borderBottomWidth : null;
    };
    return {
      head: width('[data-slot="head"] > .k2-bar'),
      status: width('[data-slot="status"] > .k2-bar') ?? width(".k2-scroll > .k2-bar:first-child"),
    };
  });

const problem = /under the head draws a line under it/;

for (const width of [1440, 390])
  test(`${width} px: a toolbar under the head draws no line, a bar of tabs keeps the one under its tabs`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(3000);
    const errors = pageErrors(page);
    try {
      await open(page);
      expect(await lines(page)).toEqual({ head: "1px", status: "0px" });
      expect(await describeV2Page(page)).not.toMatch(problem);
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: join(shots, `status-line-after-light-${width}.png`) });
      }
      // the line put back, as it was: the outline names it
      await page.addStyleTag({ content: before });
      await settled(page);
      expect(await lines(page)).toEqual({ head: "1px", status: "1px" });
      expect(await describeV2Page(page)).toMatch(problem);
      if (shots) await page.screenshot({ path: join(shots, `status-line-before-light-${width}.png`) });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
    // a bar first in the column right under the head: no line either, and the outline names it when it comes back
    const flowPage = await browser.newPage({ viewport: { width, height: 900 } });
    flowPage.setDefaultTimeout(3000);
    try {
      await open(flowPage, "#flow");
      expect(await lines(flowPage)).toEqual({ head: "1px", status: "0px" });
      expect(await describeV2Page(flowPage)).not.toMatch(problem);
      await flowPage.addStyleTag({ content: before });
      await settled(flowPage);
      expect(await describeV2Page(flowPage)).toMatch(problem);
    } finally {
      await flowPage.close();
    }
    // a status bar of its own above a table with a phone form: no line either, also where the table is a phone list
    const sharesPage = await browser.newPage({ viewport: { width, height: 900 } });
    sharesPage.setDefaultTimeout(3000);
    try {
      await open(sharesPage, "#shares");
      expect(await lines(sharesPage)).toEqual({ head: "1px", status: "0px" });
      expect(await describeV2Page(sharesPage)).not.toMatch(problem);
    } finally {
      await sharesPage.close();
    }
    // a notice first under the head meets it, also above the search of a list: the head draws no line above its tint
    for (const [hash, head] of [
      ["#notice", "0px"],
      ["#above", "0px"],
      ["#above-later", "1px"],
    ] as const) {
      const noticePage = await browser.newPage({ viewport: { width, height: 900 } });
      noticePage.setDefaultTimeout(3000);
      try {
        await open(noticePage, hash);
        expect((await lines(noticePage)).head, hash).toBe(head);
      } finally {
        await noticePage.close();
      }
    }
    const tabsPage = await browser.newPage({ viewport: { width, height: 900 } });
    tabsPage.setDefaultTimeout(3000);
    try {
      await open(tabsPage, "#tabs");
      expect((await lines(tabsPage)).status).toBe("1px");
      expect(await describeV2Page(tabsPage)).not.toMatch(problem);
    } finally {
      await tabsPage.close();
    }
  }, 30_000);

// The search stands in the column of the list, and still belongs to the block of the head: the tabs above it keep the
// block's height and draw no line. On the phone, where a table has no headings, a summary's block closes under the search.
for (const width of [1440, 390])
  for (const [hash, search] of [
    ["#search", "0px"],
    ["#search-width", "0px"],
    ["#search-summary", width === 390 ? "1px" : "0px"],
  ] as const)
    test(`${width} px, ${hash}: the head and the search of its list are one block`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(3000);
      try {
        await open(page, hash);
        const block = await page.evaluate(() => {
          const line = (selector: string) => getComputedStyle(document.querySelector(selector)!).borderBottomWidth;
          return {
            head: line('[data-slot="head"] > .k2-bar'),
            height: Math.round(document.querySelector('[data-slot="head"] > .k2-bar')!.getBoundingClientRect().height),
            search: line(".k2-filters > .k2-fbar"),
          };
        });
        expect(block).toMatchObject(hash !== "#search-summary" ? { head: "0px", height: 48, search } : { search });
      } finally {
        await page.close();
      }
    }, 30_000);
