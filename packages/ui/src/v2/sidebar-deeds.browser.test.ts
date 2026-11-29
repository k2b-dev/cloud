import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-sidebar-deeds.client";
import { measureV2Layout } from "./testing";

// The head rule (maintainer, 29.11.): a head that would only say where the page stands, with the search and the main
// action, goes. A Workspace without `head` draws no head row; its `primary` and `search` stand at the top of the sidebar,
// as two icon buttons at the end of the app's name row. On the phone the main action floats and the shell searches.
// test/v2-sidebar-deeds.client.tsx draws Gustav's frame, in Chromium and WebKit.

let css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";
/** `CLOUD_SIDEBAR_DEEDS_SHOTS=<dir>` also saves light pictures. */
const shots = process.env.CLOUD_SIDEBAR_DEEDS_SHOTS;

let browser: Browser;
let client: string;
beforeAll(async () => {
  // real icon glyphs, without a server or network: the buttons are icons alone
  let icons = readFileSync(resolve(import.meta.dir, "../../dist/tabler.css"), "utf8");
  for (const match of icons.matchAll(/url\(([^)]+\.woff2[^)]*)\)/g)) {
    const font = readFileSync(resolve(import.meta.dir, "../../dist", match[1]!.split("?")[0]!));
    icons = icons.replace(match[0], `url(data:font/woff2;base64,${font.toString("base64")})`);
  }
  css += `\n${icons}`;
  [client, browser] = await Promise.all([bundleV2Entry("v2-sidebar-deeds.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (width: number, run: (page: Page) => Promise<void>, withHead = false) => {
  const phone = width < 768;
  const context = await browser.newContext({ viewport: { width, height: 700 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    if (withHead) await page.evaluate(() => (window.__sidebarDeedsHead = true));
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.evaluate(() => document.fonts.ready.then(() => {}));
    await settled(page);
    if (shots) await page.screenshot({ path: `${shots}/sidebar-deeds-${width}${withHead ? "-head" : ""}.png` });
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** Where the pane starts against the main column: the same top means no head row above it. */
const tops = (page: Page) =>
  page.evaluate(() => ({
    main: Math.round(document.querySelector(".k2-ws-main")!.getBoundingClientRect().top),
    pane: Math.round(document.querySelector(".k2-pane")!.getBoundingClientRect().top),
  }));

test("1440 px: no head row; the search and the main action stand at the end of the app's name row", async () => {
  await open(1440, async (page) => {
    const { main, pane } = await tops(page);
    expect(pane).toBe(main);
    const title = await page.locator(".k2-nav-title").boundingBox();
    const search = page.locator(".k2-ws-side").getByRole("button", { name: "Gustav durchsuchen" });
    const create = page.locator(".k2-ws-side").getByRole("link", { name: "Neuer Chat" });
    await search.waitFor({ state: "visible" });
    await create.waitFor({ state: "visible" });
    const [searchBox, createBox] = [await search.boundingBox(), await create.boundingBox()];
    // one row with the name: the same middle, the two side by side at its end, inside the sidebar
    const middle = (box: { y: number; height: number }) => Math.round(box.y + box.height / 2);
    expect(middle(searchBox!)).toBe(middle(title!));
    expect(middle(createBox!)).toBe(middle(title!));
    expect(searchBox!.x + searchBox!.width).toBeLessThanOrEqual(createBox!.x);
    expect(createBox!.x + createBox!.width).toBeLessThanOrEqual(title!.x + title!.width + 0.5);
    // the name gives the buttons their room: its words end before them
    const words = await page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(".k2-nav-title")!);
      return range.getBoundingClientRect().right;
    });
    expect(words).toBeLessThanOrEqual(searchBox!.x);
    await search.click();
    expect(await page.evaluate(() => window.__sidebarSearches)).toBe(1);
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
  });
}, 30_000);

test("390 px: no empty row above the pane; the main action floats and the sidebar's buttons stay away", async () => {
  await open(390, async (page) => {
    const { main, pane } = await tops(page);
    expect(pane).toBe(main);
    await page.locator(".k2-fab", { hasText: "Neuer Chat" }).waitFor({ state: "visible" });
    await page.locator(".k2-ws-side-deeds").waitFor({ state: "hidden" });
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
  });
}, 30_000);

test("1440 px: a head that holds the main action keeps it; only the search moves up", async () => {
  await open(
    1440,
    async (page) => {
      const side = page.locator(".k2-ws-side");
      await side.getByRole("button", { name: "Gustav durchsuchen" }).waitFor({ state: "visible" });
      expect(await side.getByRole("link", { name: "Neuer Chat" }).count()).toBe(0);
      await page.locator('[data-slot="head"]').getByRole("link", { name: "Neuer Chat" }).waitFor({ state: "visible" });
      expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    },
    true,
  );
}, 30_000);
