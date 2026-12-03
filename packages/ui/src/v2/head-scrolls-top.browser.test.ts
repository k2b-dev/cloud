import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-head-scrolls-top.client";

// A Workspace with a `top` (test/v2-head-scrolls-top.client.tsx): on the phone its main column is the page's scroll, so
// the top scrolls away with the list. While a detail is the page, the top gives way, and the detail scrolls itself as
// it does without a top: its way back stays, and its head scrolls away with its own column (`Pane headScrolls`).
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// `HEAD_SCROLLS_SHOTS=<dir>` also saves a picture of the record scrolled
const shots = process.env.HEAD_SCROLLS_SHOTS;
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-head-scrolls-top.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("390: beside a top, an open record scrolls in its own column; its way back stays and its head scrolls away", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 700 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    const pane = ".k2-pane[data-detail]";
    const back = async () => (await page.locator(`${pane} > .k2-pane-back`).boundingBox())?.y;
    const before = await back();
    // a finger's scroll over the record moves whatever scrolls there
    await page.mouse.move(195, 500);
    await page.mouse.wheel(0, 900);
    if (shots) {
      await settled(page);
      await page.screenshot({ path: resolve(shots, "top-gescrollt-390.png") });
    }
    await page.waitForFunction((pane) => document.querySelector<HTMLElement>(`${pane} > .k2-scroll`)!.scrollTop > 0, pane);
    await settled(page);
    const found = await page.evaluate((pane) => {
      const root = document.querySelector<HTMLElement>(pane)!;
      const column = root.querySelector<HTMLElement>(":scope > .k2-scroll")!;
      return {
        // the record's own column scrolled, not the main column around it
        main: document.querySelector<HTMLElement>(".k2-ws-main")!.scrollTop,
        // its head went above its column's edge
        gone: root.querySelector(".k2-ohead")!.getBoundingClientRect().bottom <= column.getBoundingClientRect().top + 1,
      };
    }, pane);
    expect(found).toEqual({ main: 0, gone: true });
    // the way back stands where it stood
    expect(await back()).toBe(before);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
