import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-fab-room.client";
import { measureV2Layout } from "./testing";

// The floating main action on the phone (test/v2-fab-room.client.tsx): scrolled to the end, the last row of the page
// stands above the button, not under it (Weather v4 on the phone: "Ort hinzufügen" covered the last day's rain). One
// pane alone and a split whose panes stand one under the other; the wide screen has no floating action and no room.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-fab-room.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (
  options: { width: number; split?: boolean; reader?: boolean; unsaved?: boolean },
  run: (page: Page) => Promise<void>,
) => {
  const page = await browser.newPage({ viewport: { width: options.width, height: options.width < 1024 ? 844 : 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    if (options.split) await page.evaluate(() => Object.assign(window, { __k2Split: true }));
    if (options.reader) await page.evaluate(() => Object.assign(window, { __k2EmptyReader: true }));
    if (options.unsaved) await page.evaluate(() => Object.assign(window, { __k2Unsaved: true }));
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/**
 * Scrolls to the end as a person does, with the wheel over the page, then reads the last row's bottom and the floating
 * action's top. A script could also scroll a box that clips (`overflow: hidden`) and that no finger moves; the wheel
 * reaches only what really scrolls. It turns the wheel until the last row stops moving: WebKit spreads a turn over
 * several frames.
 */
const atEnd = async (page: Page) => {
  await page.mouse.move(195, 400);
  await settled(page);
  const lastRow = () =>
    page
      .locator('[data-k2-part="Row"]')
      .last()
      .evaluate((row) => row.getBoundingClientRect().bottom);
  let before = Number.NaN;
  for (let now = await lastRow(); now !== before; now = await lastRow()) {
    before = now;
    await page.mouse.wheel(0, 2000);
    await settled(page);
  }
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>('[data-k2-part="Row"]')];
    const fab = document.querySelector<HTMLElement>(".k2-fab")!;
    return {
      lastRowBottom: rows.at(-1)!.getBoundingClientRect().bottom,
      fabTop: fab.getBoundingClientRect().top,
      fabShown: getComputedStyle(fab).display !== "none",
    };
  });
};

for (const shape of ["pane", "split", "reader"] as const)
  test(`on the phone the last row of ${shape === "pane" ? "a pane" : shape === "split" ? "a split" : "a list beside the empty place of its reader"} stands above the floating main action`, async () => {
    await withPage({ width: 390, split: shape === "split", reader: shape === "reader" }, async (page) => {
      const end = await atEnd(page);
      expect(end.fabShown).toBe(true);
      // 8 px of air between the last row and the button
      expect(end.lastRowBottom).toBeLessThanOrEqual(end.fabTop - 8);
    });
  }, 30_000);

test("on the phone the floating layers stand on each other: the UnsavedBar, the action above it, a toast above both (#5473)", async () => {
  await withPage({ width: 390, unsaved: true }, async (page) => {
    const box = (selector: string) => page.locator(selector).evaluate((element) => element.getBoundingClientRect().toJSON());
    const shoot = async (name: string) => {
      const shots = process.env.FAB_ROOM_SHOTS;
      if (shots) await page.screenshot({ path: `${shots}/${name}-390.png` });
    };
    // a toast comes too: the layers stand on each other from the bottom up, the bar, the action, the toast
    await page.evaluate(() => window.__k2FabToast?.());
    await page.locator(".k2-toast").waitFor();
    await settled(page);
    await shoot("fab-unsaved");
    const bar = await box(".k2-unsaved");
    const fab = await box(".k2-fab");
    const toast = await box(".k2-toast");
    // above the bar's "Speichern", never on it; the toast above the action
    expect(fab.bottom).toBeLessThanOrEqual(bar.top - 8);
    expect(toast.bottom).toBeLessThanOrEqual(fab.top - 8);
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    // the action where it stood before: on the bar, and the layout check says so
    await page.addStyleTag({ content: ".k2-ui .k2-ws > .k2-fab { bottom: 16px !important; }" });
    await settled(page);
    await shoot("fab-unsaved-before");
    const problems = (await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems;
    expect(problems.some((problem) => /k2-fab.*k2-unsaved.*lie over each other/.test(problem))).toBe(true);
  });
}, 30_000);

test("the wide screen has no floating action and keeps no room for one", async () => {
  await withPage({ width: 1440 }, async (page) => {
    const room = await page.evaluate(() => {
      const scroll = document.querySelector<HTMLElement>(".k2-ws-main > .k2-pane > .k2-scroll")!;
      return getComputedStyle(scroll, "::after").height;
    });
    expect(["auto", "0px"]).toContain(room);
  });
}, 30_000);
