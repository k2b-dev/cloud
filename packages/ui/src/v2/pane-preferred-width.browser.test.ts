import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-pane-preferred-width.demo";
import { measureV2Layout } from "./testing";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// 1840 px window, 1624 px workspace: the host leaves 108 px on either side.
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0 108px; display: flex; }";
let browser: Browser;
let bundle: string;
let markup: string;
let sideBundle: string;
let sideMarkup: string;
let equalBundle: string;
let equalMarkup: string;
let belowBundle: string;
let belowMarkup: string;
beforeAll(async () => {
  [browser, bundle, markup, sideBundle, sideMarkup, equalBundle, equalMarkup, belowBundle, belowMarkup] = await Promise.all([
    launchBrowser(),
    demoBundle("../v2-pane-preferred-width"),
    serverMarkup("../v2-pane-preferred-width"),
    demoBundle("../v2-pane-side-preferred-width"),
    serverMarkup("../v2-pane-side-preferred-width"),
    demoBundle("../v2-pane-equal-preferred-width"),
    serverMarkup("../v2-pane-equal-preferred-width"),
    demoBundle("../v2-pane-below-preferred-width"),
    serverMarkup("../v2-pane-below-preferred-width"),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const read = (page: Page) =>
  page.evaluate(() => {
    const workspace = document.querySelector<HTMLElement>("[data-k2-workspace]")!;
    const side = workspace.querySelector(".k2-ws-side")!.getBoundingClientRect();
    const list = workspace.querySelector('section[aria-label="Orders"]')!.getBoundingClientRect();
    return {
      room: Number(workspace.dataset.k2Room),
      side: Math.round(side.width),
      list: Math.round(list.width),
      overflow: workspace.scrollWidth > workspace.clientWidth + 1,
    };
  });

const withPage = async (
  width: number,
  run: (page: Page, initial: Awaited<ReturnType<typeof read>>) => Promise<void>,
  contextual: boolean | "equal" | "below" = false,
) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const errors = pageErrors(page);
  page.setDefaultTimeout(2000);
  const selectedMarkup = contextual === "equal" ? equalMarkup : contextual === "below" ? belowMarkup : contextual ? sideMarkup : markup;
  const selectedBundle = contextual === "equal" ? equalBundle : contextual === "below" ? belowBundle : contextual ? sideBundle : bundle;
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}${contextual ? "#root { inset: 0; }" : ""}</style></head><body class="k2-ui"><div id="root">${selectedMarkup}</div></body></html>`,
    );
    await settled(page);
    const initial = await read(page);
    await page.addScriptTag({ content: selectedBundle });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    expect(await read(page)).toEqual(initial);
    await run(page, initial);
    expect(errors).toEqual([]);
    expect((await measureV2Layout(page)).problems).toEqual([]);
  } finally {
    await page.close();
  }
};

for (const [width, side] of [
  [2200, 248],
  [1840, 56],
  [1640, 56],
] as const)
  test(`${width}: the sidebar reserves a preferred list width, on the server and in the browser`, async () => {
    await withPage(width, async (_page, initial) => {
      expect(initial).toMatchObject({ room: 1776, side, overflow: false });
      if (width >= 1840) expect(initial.list).toBeGreaterThanOrEqual(1126);
      else {
        expect(initial.list).toBeLessThan(1126);
        expect(initial.list).toBeGreaterThanOrEqual(640);
      }
    });
  }, 30_000);

test("the preferred width does not raise the list grip's minimum", async () => {
  await withPage(1840, async (page) => {
    const grip = page.getByRole("separator", { name: "Orders", exact: true });
    await grip.focus();
    await page.keyboard.press("Home");
    await settled(page);
    expect(await grip.getAttribute("aria-valuemin")).toBe("640");
    expect((await read(page)).list).toBe(640);
    expect((await read(page)).side).toBe(56);
  });
}, 30_000);

test("without a rail the sidebar becomes a drawer for the same preferred width", async () => {
  await withPage(1840, async (page) => {
    await page.evaluate(() => window.__paneRail?.(false));
    await settled(page);
    expect(await read(page)).toMatchObject({ room: 1776, side: 0, overflow: false });
    expect((await read(page)).list).toBeGreaterThanOrEqual(1126);
  });
}, 30_000);

test("without a preference, or with one below the minimum, only the minimum is reserved", async () => {
  await withPage(1840, async (page) => {
    for (const preferred of [undefined, 200]) {
      await page.evaluate((width) => window.__panePreference?.(width), preferred);
      await settled(page);
      expect(await read(page)).toMatchObject({ room: 1290, side: 248, overflow: false });
    }
  });
}, 30_000);

test("a declared detail keeps the same room when it closes and opens", async () => {
  await withPage(1840, async (page, initial) => {
    for (const open of [false, true]) {
      await page.evaluate((open) => window.__paneDetail?.(open), open);
      await settled(page);
      expect(await read(page)).toEqual(initial);
    }
  });
}, 30_000);

test("a nested split passes its preferred widths to the workspace without raising its minimum", async () => {
  await withPage(1840, async (page) => {
    await page.evaluate(() => window.__paneNested?.(true));
    await settled(page);
    expect(await read(page)).toMatchObject({ room: 1977, side: 56, overflow: false });
    await page.evaluate(() => window.__panePreference?.(undefined));
    await settled(page);
    expect(await read(page)).toMatchObject({ room: 1491, side: 248, overflow: false });
  });
}, 30_000);

for (const [width, side] of [
  [1200, 56],
  [1440, 248],
] as const)
  test(`${width}: an initially nested main preference survives an optional side pane on server and client`, async () => {
    await withPage(
      width,
      async (page, initial) => {
        expect(initial).toMatchObject({ room: 1375, side, overflow: false });
        expect(initial.list).toBeGreaterThanOrEqual(1126);
        await page.evaluate(() => window.__panePreference?.(undefined));
        await settled(page);
        expect(await read(page)).toMatchObject({ room: 649, side: 248, overflow: false });
      },
      true,
    );
  }, 30_000);

for (const preference of ["equal", "below"] as const)
  test(`an explicit preference ${preference} the minimum still counts through an initially nested side split`, async () => {
    await withPage(
      1200,
      async (_page, initial) => {
        expect(initial).toMatchObject({ room: 1375, side: 56, overflow: false });
        expect(initial.list).toBeGreaterThanOrEqual(1126);
      },
      preference,
    );
  }, 30_000);
