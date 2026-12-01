import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-phone.client";
import { measureV2Layout } from "./testing";

// #4942: a v2 Table with a phone form built its hidden phone list in the browser too, about ten elements a row (in
// Tools' webhook tester 1,001 of 2,891 elements, 45–70 ms). The browser builds it only once it shows: a wide window
// gets the table alone, a phone the list in its first picture, and a window that narrows gets the list then.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-table-phone.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(5000);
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

const read = (page: Page) =>
  page.evaluate(() => ({
    elements: document.querySelectorAll("#root *").length,
    phoneFrames: document.querySelectorAll(".k2-table-phone").length,
    // all-forms: the test is about which phone rows the browser builds, also while the phone form is hidden
    phoneRows: document.querySelectorAll(".k2-table-phone .k2-row").length,
    tableShown: getComputedStyle(document.querySelector(".k2-table-scroll")!).display !== "none",
    render: Math.round(window.__k2Render ?? 0),
  }));

test("a wide window builds the table alone: the phone form keeps its empty frame", async () => {
  await withPage(1440, async (page) => {
    const found = await read(page);
    console.log(`table phone ${browserName} 1440: ${found.elements} elements, render ${found.render} ms`);
    expect(found).toMatchObject({ phoneFrames: 1, phoneRows: 0, tableShown: true });
    expect((await measureV2Layout(page, { root: "#root" })).problems).toEqual([]);
  });
});

test("a phone gets its list in the first picture, and a window that narrows gets it then", async () => {
  await withPage(390, async (page) => {
    const found = await read(page);
    console.log(`table phone ${browserName} 390: ${found.elements} elements, render ${found.render} ms`);
    expect(found).toMatchObject({ phoneFrames: 1, phoneRows: 100, tableShown: false });
    expect((await measureV2Layout(page, { root: "#root" })).problems).toEqual([]);
  });
  await withPage(1440, async (page) => {
    const wide = await read(page);
    await page.setViewportSize({ width: 390, height: 900 });
    // narrow, the phone form shows: its hundred rows are drawn
    await page.waitForFunction(
      () => [...document.querySelectorAll(".k2-table-phone .k2-row")].filter((row) => row.getClientRects().length > 0).length === 100,
    );
    await settled(page);
    const narrow = await read(page);
    expect(narrow).toMatchObject({ phoneRows: 100, tableShown: false });
    // the list's rows, about five elements each here (more with marks and avatars), which the wide window did not build
    expect(narrow.elements - wide.elements).toBeGreaterThanOrEqual(5 * 100);
    // back to wide, the list stays built and hidden, and the table shows again
    await page.setViewportSize({ width: 1440, height: 900 });
    await settled(page);
    expect(await read(page)).toMatchObject({ phoneRows: 100, tableShown: true });
  });
});
