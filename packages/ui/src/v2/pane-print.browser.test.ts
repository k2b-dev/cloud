import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-print.client";

// `Pane print` (test/v2-print.client.tsx): the browser's print (its `beforeprint` and `afterprint`, as Ctrl+P sends
// them, with no button of the app) prints the reader alone, at its full length, without its controls and without the
// page around it, also a shell outside the v2 scope; light from a dark page, its app colour and avatar readable, also
// beside v1's print sheet. On screen nothing changes, and the marks go with the print.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const v1Print = readFileSync(resolve(import.meta.dir, "../styles/print.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 40px 0 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-print.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Setup = { theme: "light" | "dark"; v1?: boolean };
const withPage = async ({ theme, v1 }: Setup, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    // with v1's sheet, the page is a dark v1 page (`.k2b-ui.dark`) and the v2 scope takes its theme from it
    const body = v1 ? `<body class="k2b-ui dark">` : "<body>";
    const scope = v1 ? `class="k2-ui"` : `class="k2-ui" data-theme="${theme}"`;
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${v1 ? v1Print : ""}</style><style>${css}</style><style>${testCss}</style></head>${body}<header id="shell">Cloud</header><div id="root" ${scope} style="--k2-app: #7c3aed"></div></body></html>`,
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

/** The browser starts to print, as with Ctrl+P: `beforeprint`, then paper (until the pane has loaded its watch). */
const startPrint = async (page: Page) => {
  await page.waitForFunction(() => {
    window.dispatchEvent(new Event("beforeprint"));
    return document.documentElement.hasAttribute("data-k2-print");
  });
  await page.emulateMedia({ media: "print" });
  await settled(page);
};
/** The print is done or cancelled: `afterprint`, back to the screen. */
const endPrint = async (page: Page) => {
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await page.emulateMedia({ media: "screen" });
  await settled(page);
};
const marks = (page: Page) =>
  page.evaluate(() => ({
    page: document.documentElement.hasAttribute("data-k2-print"),
    way: document.querySelectorAll("[data-k2-print-path]").length,
  }));

/** What prints: which parts show, how long the reader is against its rows, and its ink, paper and contrasts. */
const paper = (page: Page) =>
  page.evaluate(() => {
    const shown = (selector: string) => {
      const element = document.querySelector(selector);
      return element ? getComputedStyle(element).display !== "none" && element.getClientRects().length > 0 : null;
    };
    const channels = (color: string) => (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
    const luminance = (color: string) => {
      const [r, g, b] = channels(color).map((value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const contrast = (a: string, b: string) => {
      const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return Math.round(((light! + 0.05) / (dark! + 0.05)) * 10) / 10;
    };
    const reader = document.querySelector<HTMLElement>(".k2-pane[data-detail]")!;
    const rows = reader.querySelectorAll('[data-k2-part="Row"]');
    const last = rows[rows.length - 1]!.getBoundingClientRect();
    const scroll = reader.querySelector<HTMLElement>(".k2-scroll")!;
    const style = getComputedStyle(reader);
    const app = getComputedStyle(reader.querySelector('.k2-text[data-tone="app"]')!);
    const avatar = getComputedStyle(reader.querySelector(".k2-av")!);
    return {
      shell: shown("#shell"),
      list: shown(".k2-pane:not([data-detail])"),
      reader: shown(".k2-pane[data-detail]"),
      title: shown('.k2-pane[data-detail] [data-slot="head"] .k2-text'),
      buttons: [...reader.querySelectorAll(".k2-btn")].filter((button) => getComputedStyle(button).display !== "none").length,
      field: shown(".k2-pane[data-detail] .k2-input"),
      way: shown(".k2-pane[data-detail] .k2-pane-back"),
      actingChip: shown(".k2-pane[data-detail] button.k2-chip"),
      stateChip: shown(".k2-pane[data-detail] span.k2-chip"),
      notice: shown('.k2-pane[data-detail] [data-k2-part="Notice"]'),
      // the whole column flows: nothing scrolls inside it, and the last row stands below the screen
      scrolls: scroll.scrollHeight > scroll.clientHeight + 1,
      lastBelowScreen: last.top > window.innerHeight,
      rowsKeepTogether: getComputedStyle(rows[0]!).breakInside,
      ink: style.color,
      background: style.backgroundColor,
      appReadable: contrast(app.color, style.backgroundColor) >= 4.5,
      avatarReadable: contrast(avatar.color, avatar.backgroundColor) >= 4.5,
    };
  });

const printed = {
  shell: false,
  list: false,
  reader: true,
  title: true,
  buttons: 0,
  field: false,
  way: false,
  actingChip: false,
  stateChip: true,
  notice: true,
  scrolls: false,
  lastBelowScreen: true,
  rowsKeepTogether: "avoid",
  ink: "rgb(27, 30, 36)",
  background: "rgb(255, 255, 255)",
  appReadable: true,
  avatarReadable: true,
};

test("the browser's print prints the pane alone, at its full length, with its title and without its controls", async () => {
  await withPage({ theme: "light" }, async (page) => {
    await startPrint(page);
    expect(await paper(page)).toEqual(printed);
    // done or cancelled: the marks go, and the next print sets them again
    await endPrint(page);
    expect(await marks(page)).toEqual({ page: false, way: 0 });
    await startPrint(page);
    expect((await paper(page)).list).toBe(false);
  });
}, 30_000);

test("a dark page prints its pane light: dark ink on white, its app colour and avatar readable", async () => {
  await withPage({ theme: "dark" }, async (page) => {
    const screen = await paper(page);
    await startPrint(page);
    expect(await paper(page)).toEqual(printed);
    // on screen the dark theme stays
    await endPrint(page);
    expect(await paper(page)).toEqual(screen);
    expect(screen.background).not.toBe("rgb(255, 255, 255)");
  });
}, 30_000);

test("beside v1's print sheet, a dark v1 page leaves the v2 pane its own light colours on paper", async () => {
  await withPage({ theme: "dark", v1: true }, async (page) => {
    await startPrint(page);
    const shown = await paper(page);
    expect({ list: shown.list, reader: shown.reader, appReadable: shown.appReadable, avatarReadable: shown.avatarReadable }).toEqual({
      list: false,
      reader: true,
      appReadable: true,
      avatarReadable: true,
    });
    // v1 inks a dark page's region near-black; the v2 pane keeps its app colour instead
    const app = await page.evaluate(() => getComputedStyle(document.querySelector('.k2-text[data-tone="app"]')!).color);
    expect(app).not.toBe("rgb(27, 30, 36)");
  });
}, 30_000);

test("on screen the pane that prints changes nothing, and without the browser's print it marks nothing", async () => {
  await withPage({ theme: "light" }, async (page) => {
    const before = await paper(page);
    expect(await marks(page)).toEqual({ page: false, way: 0 });
    await page.evaluate(() => window.__k2Print?.(false));
    await settled(page);
    expect(await paper(page)).toEqual(before);
    // a pane that no longer prints neither watches nor marks
    await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
    expect(await marks(page)).toEqual({ page: false, way: 0 });
    expect(await page.locator("[data-print-region]").count()).toBe(0);
  });
}, 30_000);
