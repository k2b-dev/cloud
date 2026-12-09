import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-headless-admin.client";
import { measureV2Layout } from "./testing";
import { textEdge } from "./tokens";

// A list without a workspace head (the head rule, 29.11.) keeps every place it had in a head: at 1024 px the drawer's
// button costs no row of its own but stands at the start of the first line; the main action the floating button
// repeats leaves the status row on the phone as it leaves a head; a search in a status row folds to its symbol where
// the lead would be cut; and a pane head of only actions keeps the head's height beside an open detail (K1).
// test/v2-headless-admin.client.tsx draws Cloud's metrics after the rule, in Chromium and WebKit.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
/** On a wide window the workspace stands beside Cloud's 66 px rail, as in an app: 958 px at 1024. */
const testCss = (phone: boolean) =>
  `html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0 0 0 ${phone ? 0 : 66}px; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }`;
/** `CLOUD_HEADLESS_SHOTS=<dir>` also saves light pictures. */
const shots = process.env.CLOUD_HEADLESS_SHOTS;

let browser: Browser;
let client: string;
let icons: string;
beforeAll(async () => {
  // real icon glyphs, without a server or network: the drawer's button, the folded search and the menu are symbols
  icons = readFileSync(resolve(import.meta.dir, "../../dist/tabler.css"), "utf8");
  for (const match of icons.matchAll(/url\(([^)]+\.woff2[^)]*)\)/g)) {
    const font = readFileSync(resolve(import.meta.dir, "../../dist", match[1]!.split("?")[0]!));
    icons = icons.replace(match[0], `url(data:font/woff2;base64,${font.toString("base64")})`);
  }
  [client, browser] = await Promise.all([bundleV2Entry("v2-headless-admin.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Case = { open?: boolean; actions?: boolean };
const open = async (width: number, at: Case, run: (page: Page) => Promise<void>) => {
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height: 700 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${icons}</style><style>${testCss(phone)}</style></head><body class="k2-ui" data-k2-host-navigation><div id="root"></div></body></html>`,
    );
    await page.evaluate((at) => (window.__headless = at), at);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.evaluate(() => document.fonts.ready.then(() => {}));
    await settled(page);
    if (shots) await page.screenshot({ path: `${shots}/headless-${width}${at.open ? "-open" : ""}${at.actions ? "-actions" : ""}.png` });
    await run(page);
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

type Box = { left: number; right: number; top: number; bottom: number; middle: number };
const boxOf = (page: Page, selector: string) =>
  page.evaluate((selector) => {
    const element = [...document.querySelectorAll(selector)].find((found) => found.getClientRects().length > 0);
    if (!element) return null;
    const r = element.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, middle: r.top + r.height / 2 } satisfies Box;
  }, selector);

test("1024 px: the drawer's button stands at the start of the status row, and no row holds it alone", async () => {
  await open(1024, {}, async (page) => {
    expect(await boxOf(page, ".k2-ws-side")).toBeNull();
    const toggle = await boxOf(page, ".k2-ws-toggle");
    const main = await boxOf(page, ".k2-ws-main");
    const pane = await boxOf(page, 'section[aria-label="Metriken"]');
    const status = await boxOf(page, '[data-slot="status"] > .k2-bar');
    const lead = await boxOf(page, ".k2-status-lead");
    expect(toggle).not.toBeNull();
    // no row of its own: the list starts at the top of the main column
    expect(Math.round(pane!.top)).toBe(Math.round(main!.top));
    // in the status row's line, before its lead
    expect(Math.abs(toggle!.middle - status!.middle)).toBeLessThanOrEqual(1);
    expect(lead!.left).toBeGreaterThanOrEqual(toggle!.right + 4);
  });
}, 30_000);

test("1440 px: no drawer, no button, the lead at the text edge", async () => {
  await open(1440, {}, async (page) => {
    expect(await boxOf(page, ".k2-ws-toggle")).toBeNull();
    const pane = await boxOf(page, 'section[aria-label="Metriken"]');
    const lead = await boxOf(page, ".k2-status-lead");
    expect(Math.round(lead!.left - pane!.left)).toBe(textEdge.wide);
  });
}, 30_000);

test("390 px: the main action floats and leaves the status row; the lead is whole and the search is its symbol", async () => {
  await open(390, {}, async (page) => {
    await page.locator(".k2-fab", { hasText: "Neues Token" }).waitFor({ state: "visible" });
    expect(await boxOf(page, '[data-slot="status"] [data-floats]')).toBeNull();
    const lead = await page.locator(".k2-status-lead").evaluate((element) => ({
      cut: element.scrollWidth > element.clientWidth + 1,
      text: element.textContent,
    }));
    expect(lead).toEqual({ cut: false, text: "2 von 3 Metriken" });
    const search = await boxOf(page, '[data-slot="status"] .k2-input[data-search]');
    expect(search!.right - search!.left).toBeLessThanOrEqual(40);
  });
}, 30_000);

test("1440 px, a token open: a list head of only actions is as high as the detail's head (K1)", async () => {
  await open(1440, { open: true, actions: true }, async (page) => {
    // the slots draw no box of their own: their bars are the heads
    const list = await boxOf(page, 'section[aria-label="Metriken"] > [data-slot="head"] > .k2-bar');
    const detail = await boxOf(page, 'section[aria-label="Token Werkstatt Nord"] > [data-slot="head"] > .k2-bar');
    expect(Math.round(list!.top)).toBe(Math.round(detail!.top));
    expect(Math.round(list!.bottom - list!.top)).toBe(Math.round(detail!.bottom - detail!.top));
  });
}, 30_000);
