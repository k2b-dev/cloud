import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-print.client";

// `Pane print` (test/v2-print.client.tsx): on paper the reader prints alone, at its full length, without its controls
// and without the page around it, also a shell outside the v2 scope; light from a dark page too. On screen nothing changes,
// and the marks go with the print.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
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

const withPage = async (theme: "light" | "dark", run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body><header id="shell">Cloud</header><div id="root" class="k2-ui" data-theme="${theme}"></div></body></html>`,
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

const setPrint = async (page: Page, on: boolean) => {
  await page.evaluate((value) => window.__k2Print?.(value), on);
  await settled(page);
};

/** What prints: which parts show, how long the reader is against its rows, and its ink and paper. */
const paper = (page: Page) =>
  page.evaluate(() => {
    const shown = (selector: string) => {
      const element = document.querySelector(selector);
      return element ? getComputedStyle(element).display !== "none" && element.getClientRects().length > 0 : null;
    };
    const reader = document.querySelector<HTMLElement>(".k2-pane[data-detail]")!;
    const rows = reader.querySelectorAll('[data-k2-part="Row"]');
    const last = rows[rows.length - 1]!.getBoundingClientRect();
    const scroll = reader.querySelector<HTMLElement>(".k2-scroll")!;
    const style = getComputedStyle(reader);
    return {
      shell: shown("#shell"),
      list: shown(".k2-pane:not([data-detail])"),
      reader: shown(".k2-pane[data-detail]"),
      title: shown('.k2-pane[data-detail] [data-slot="head"] .k2-text'),
      buttons: [...reader.querySelectorAll(".k2-btn")].filter((button) => getComputedStyle(button).display !== "none").length,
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
    };
  });

test("a pane set to print prints alone, at its full length, with its title and without its controls", async () => {
  await withPage("light", async (page) => {
    await setPrint(page, true);
    await page.emulateMedia({ media: "print" });
    await settled(page);
    expect(await paper(page)).toEqual({
      shell: false,
      list: false,
      reader: true,
      title: true,
      buttons: 0,
      way: false,
      actingChip: false,
      stateChip: true,
      notice: true,
      scrolls: false,
      lastBelowScreen: true,
      rowsKeepTogether: "avoid",
      ink: "rgb(9, 9, 11)",
      background: "rgb(255, 255, 255)",
    });
  });
}, 30_000);

test("a dark page prints its pane as dark ink on light paper", async () => {
  await withPage("dark", async (page) => {
    await setPrint(page, true);
    await page.emulateMedia({ media: "print" });
    await settled(page);
    const { ink, background } = await paper(page);
    expect({ ink, background }).toEqual({ ink: "rgb(9, 9, 11)", background: "rgb(255, 255, 255)" });
    // on screen the dark theme stays
    await page.emulateMedia({ media: "screen" });
    await settled(page);
    expect((await paper(page)).background).not.toBe("rgb(255, 255, 255)");
  });
}, 30_000);

test("on screen print changes nothing, and its marks go with it", async () => {
  await withPage("light", async (page) => {
    const before = await paper(page);
    await setPrint(page, true);
    expect(await page.evaluate(() => document.documentElement.hasAttribute("data-k2-print"))).toBe(true);
    expect(await paper(page)).toEqual(before);
    await setPrint(page, false);
    expect(
      await page.evaluate(() => ({
        page: document.documentElement.hasAttribute("data-k2-print"),
        way: document.querySelectorAll("[data-k2-print-path]").length,
        region: document.querySelectorAll("[data-print-region]").length,
      })),
    ).toEqual({ page: false, way: 0, region: 0 });
    // without the marks, paper shows the page as it is
    await page.emulateMedia({ media: "print" });
    await settled(page);
    expect((await paper(page)).list).toBe(true);
  });
}, 30_000);
