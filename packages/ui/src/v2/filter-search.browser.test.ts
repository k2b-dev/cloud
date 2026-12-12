import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import { measureV2Layout } from "./testing";

declare global {
  interface Window {
    __filterSearchRef: () => HTMLInputElement | HTMLTextAreaElement | undefined;
  }
}

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
const fonts = readFileSync(resolve(dist, "plex.css"), "utf8");
let browser: Browser;
let bundle: string;
let markup: string;
let regressionBundle: string;
let regressionMarkup: string;
beforeAll(async () => {
  [browser, bundle, markup, regressionBundle, regressionMarkup] = await Promise.all([
    launchBrowser(),
    demoBundle("../v2-filter-search"),
    serverMarkup("../v2-filter-search"),
    demoBundle("../v2-filter-search-regressions"),
    serverMarkup("../v2-filter-search-regressions"),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (
  width: number,
  run: (page: Page) => Promise<void>,
  beforeMount?: (page: Page) => Promise<void>,
  regression = false,
) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2500);
  const errors = pageErrors(page);
  await page.route("http://filter-search.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/fonts/")) return route.fulfill({ body: readFileSync(resolve(dist, `.${path}`)) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><style>${fonts}${css}html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${regression ? regressionMarkup : markup}</div></body></html>`,
    });
  });
  try {
    await page.goto("http://filter-search.test/orders");
    await page.evaluate(() => document.fonts.ready);
    await beforeMount?.(page);
    await page.addScriptTag({ content: regression ? regressionBundle : bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
    expect((await measureV2Layout(page)).problems).toEqual([]);
  } finally {
    await page.close();
  }
};

test("adding a field across the folding threshold opens an accessible editor in the sheet", async () => {
  await withPage(
    1800,
    async (page) => {
      const width = await page.evaluate(() =>
        Math.ceil(innerWidth - document.querySelector(".k2-fbar-search")!.getBoundingClientRect().width + 421),
      );
      expect(width).toBeGreaterThan(1024);
      await page.setViewportSize({ width, height: 800 });
      await settled(page);
      expect(await page.locator(".k2-fbar-flow").evaluate((element) => element.hasAttribute("inert"))).toBe(false);
      await page.locator(".k2-fbar-add").getByRole("button", { name: "Filter", exact: true }).click();
      await page.getByRole("menuitem", { name: "Additional delivery instructions", exact: true }).click();
      const sheet = page.getByRole("dialog");
      await sheet.waitFor();
      const option = sheet.getByRole("option", { name: "Collect at workshop", exact: true });
      expect(await option.evaluate((element) => element.closest('[inert], [aria-hidden="true"]') === null)).toBe(true);
      await option.click();
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "hidden" });
      await page.locator(".k2-fbar-fold button").click();
      await sheet.getByRole("button", { name: /Additional delivery instructions.*Collect at workshop/ }).waitFor();
      await page.keyboard.press("Escape");
    },
    undefined,
    true,
  );
}, 30000);

test("resetting one required worded field preserves unrelated filters and search", async () => {
  await withPage(
    1800,
    async (page) => {
      await page.getByRole("button", { name: "Status: Paid", exact: true }).click();
      await page.locator(".k2-fed").getByRole("button", { name: "Reset", exact: true }).click();
      await page.getByRole("button", { name: "Status: Open", exact: true }).waitFor();
      expect(await page.getByRole("button", { name: "Delivery destination: North workshop", exact: true }).count()).toBe(1);
      expect(await page.getByRole("button", { name: "Financial year: 2026", exact: true }).count()).toBe(1);
      expect(await page.getByRole("searchbox", { name: "Search orders" }).inputValue()).toBe("oak");
      await page.getByRole("button", { name: "Status: Open", exact: true }).click();
      expect(await page.locator(".k2-fed").getByRole("button", { name: "Reset", exact: true }).count()).toBe(0);
      await page.keyboard.press("Escape");
    },
    undefined,
    true,
  );
}, 30000);

test("a worded lookup keeps its unresolved-value warning when its resolver finds no match", async () => {
  await withPage(
    1800,
    async (page) => {
      const buyer = page.getByRole("button", { name: "Buyer: deleted", exact: true });
      expect(await buyer.getByRole("img", { name: "Name not found. The entry may have been deleted.", exact: true }).count()).toBe(1);
    },
    undefined,
    true,
  );
}, 30000);

const read = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector<HTMLElement>(".k2-fbar")!;
    const search = root.querySelector<HTMLElement>(".k2-input")!;
    const input = search.querySelector("input")!;
    const box = search.getBoundingClientRect();
    const style = getComputedStyle(search);
    const bar = getComputedStyle(root);
    const buttons = [...root.querySelectorAll<HTMLElement>(".k2-stmt-b")];
    const main = root.querySelector(".k2-fbar-main")!.getBoundingClientRect();
    const shown = buttons.filter((button) => {
      const box = button.getBoundingClientRect();
      return getComputedStyle(button).visibility !== "hidden" && box.top >= main.top && box.bottom <= main.bottom;
    });
    const quick = root.querySelector<HTMLElement>(".k2-fbar-shortcut")!;
    return {
      preferred: Number.parseFloat(bar.getPropertyValue("--k2-filter-search-width")),
      available: root.clientWidth - Number.parseFloat(bar.paddingLeft) - Number.parseFloat(bar.paddingRight),
      width: Math.round(box.width),
      height: box.height,
      radius: style.borderRadius,
      font: getComputedStyle(input).fontSize,
      inner: style.paddingLeft,
      top: bar.paddingTop,
      bottom: bar.paddingBottom,
      border: bar.borderTopWidth + "/" + bar.borderBottomWidth,
      headBorder: getComputedStyle(root.closest(".k2-bar")!).borderBottomWidth,
      visible: shown.map((button) => button.textContent?.trim()),
      heights: shown.map((button) => button.getBoundingClientRect().height),
      folded: root.hasAttribute("data-folded"),
      flowInert: root.querySelector<HTMLElement>(".k2-fbar-flow")!.inert,
      quickVisible: getComputedStyle(quick).display !== "none" && quick.getBoundingClientRect().width > 0,
      quickTop: quick.getBoundingClientRect().top,
      searchBottom: box.bottom,
      overflow: root.scrollWidth > root.clientWidth + 1,
    };
  });

for (const width of [375, 768, 1024, 1440])
  test(`${width}: five worded filters yield to the search, with the approved control sizes and no hairlines`, async () => {
    await withPage(width, async (page) => {
      const state = await read(page);
      expect(state).toMatchObject({
        preferred: 420,
        height: 36,
        radius: "9px",
        font: "14px",
        inner: "12px",
        border: "0px/0px",
        headBorder: "0px",
        quickVisible: true,
        overflow: false,
      });
      expect(state.top).toBe(width < 1024 ? "12px" : "20px");
      expect(state.bottom).toBe(width < 1024 ? "8px" : "12px");
      if (width === 1440) {
        expect(state.folded).toBe(false);
        expect(state.visible).toEqual(["Kind: Invoice", "Status: Open", "Owner: Mira", "Year: 2026", "Place: North"]);
        expect(state.heights).toEqual([36, 36, 36, 36, 36]);
      } else {
        expect(state.folded).toBe(true);
        expect(state.flowInert).toBe(true);
        expect(state.visible).toEqual([]);
      }
      if (width < 1024) {
        expect(state.width).toBe(width - 32);
        expect(state.quickTop).toBeGreaterThanOrEqual(state.searchBottom + 8);
        const dropdown = await page.locator(".k2-fbar-fold > .k2-btn").boundingBox();
        expect(dropdown!.height).toBe(state.height);
        expect(
          await page.locator(".k2-stmt-b").evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height)),
        ).toEqual([state.height, state.height, state.height, state.height, state.height]);
      } else expect(state.width).toBeGreaterThanOrEqual(420);
      if (process.env.FILTER_SEARCH_SHOTS && (width === 375 || width === 1440)) {
        mkdirSync(process.env.FILTER_SEARCH_SHOTS, { recursive: true });
        // The formerly commented "before" motif now shows the current shared toolbar, with its original data.
        await page.screenshot({ path: resolve(process.env.FILTER_SEARCH_SHOTS, `06-6244-vorher-light-${width}.png`) });
        await page.screenshot({ path: resolve(process.env.FILTER_SEARCH_SHOTS, `06-6244-nachher-light-${width}.png`) });
      }
      await page.getByRole("searchbox", { name: "Search orders" }).fill("oak");
      expect(await page.getByRole("searchbox").inputValue()).toBe("oak");
    });
  }, 30_000);

test("the worded button uses the existing editor, including clearing to an unset worded field", async () => {
  await withPage(1440, async (page) => {
    await page.getByRole("button", { name: "Kind: Invoice", exact: true }).click();
    await settled(page);
    // The toolbar's 36 px controls must not restyle the editor's own compact text action.
    expect(
      await page.getByRole("button", { name: "Remove", exact: true }).evaluate((element) => element.getBoundingClientRect().height),
    ).toBe(28);
    await page.getByRole("option", { name: "Offer", exact: true }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Kind: Offer", exact: true }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Kind: Offer", exact: true }).click();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await page.getByRole("button", { name: "Kind", exact: true }).waitFor({ state: "visible" });
  });
}, 30_000);

for (const width of [375, 1024, 1440])
  test(`${width}: fitting the server-rendered bar does not move the table down or up`, async () => {
    let before: Awaited<ReturnType<typeof position>> | undefined;
    const position = (page: Page) =>
      page.evaluate(() => ({
        bar: document.querySelector(".k2-fbar")!.getBoundingClientRect().height,
        table: document.querySelector(".k2-table")!.getBoundingClientRect().top,
        controls: [...document.querySelectorAll(".k2-fbar .k2-input, .k2-fbar .k2-stmt-b, .k2-fbar-fold button, .k2-fbar-shortcut")].map(
          (element) => {
            const box = element.getBoundingClientRect();
            return { x: box.x, y: box.y, width: box.width, height: box.height };
          },
        ),
      }));
    await withPage(
      width,
      async (page) => {
        expect(await position(page)).toEqual(before!);
      },
      async (page) => {
        before = await position(page);
        expect(await page.locator(".k2-fbar-flow").evaluate((element) => element.hasAttribute("inert"))).toBe(true);
      },
    );
  }, 30_000);

test("desktop fitting lets an open editor finish before folding its field away", async () => {
  await withPage(1440, async (page) => {
    await page.getByRole("button", { name: "Kind: Invoice", exact: true }).click();
    await page.getByRole("option", { name: "Offer", exact: true }).waitFor({ state: "visible" });
    await page.setViewportSize({ width: 1100, height: 800 });
    await settled(page);
    expect((await read(page)).folded).toBe(false);
    await page.getByRole("option", { name: "Offer", exact: true }).click();
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector(".k2-fbar")?.hasAttribute("data-folded"));
    expect((await read(page)).folded).toBe(true);
    await page.locator(".k2-fbar-fold button").click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /Kind.*Offer/ })
      .waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
  });
}, 30_000);

for (const paneWidth of [400, 600])
  test(`${paneWidth}: a narrow desktop pane keeps the search room and the server's table position`, async () => {
    let before: number | undefined;
    await withPage(
      1440,
      async (page) => {
        expect(await page.locator(".k2-table").evaluate((element) => element.getBoundingClientRect().top)).toBe(before!);
        const state = await read(page);
        expect(state).toMatchObject({ folded: true, flowInert: true, overflow: false });
        expect(state.width).toBeGreaterThanOrEqual(Math.floor(Math.min(state.preferred, state.available)));
        await page.locator(".k2-fbar-fold button").click();
        await page.getByRole("dialog").waitFor({ state: "visible" });
        await page.keyboard.press("Escape");
      },
      async (page) => {
        await page.addStyleTag({ content: `#root{right:auto;width:${paneWidth}px}.k2-fbar-tail{width:220px}` });
        before = await page.locator(".k2-table").evaluate((element) => element.getBoundingClientRect().top);
      },
    );
  }, 30_000);

for (const width of [375, 1024])
  test(`${width}: folded filters open the existing sheet, with all five fields`, async () => {
    await withPage(width, async (page) => {
      await page.locator(".k2-fbar-fold button").click();
      const sheet = page.getByRole("dialog");
      await sheet.waitFor({ state: "visible" });
      for (const name of ["Kind", "Status", "Owner", "Year", "Place"])
        expect(await sheet.getByRole("button", { name: new RegExp(name) }).count()).toBeGreaterThan(0);
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "hidden" });
      expect(await page.locator(".k2-fbar-fold button").evaluate((element) => element === document.activeElement)).toBe(true);
    });
  }, 30_000);

test("resizing folds before 420, preserves focus, then brings the field buttons back", async () => {
  await withPage(1440, async (page) => {
    await page.getByRole("button", { name: "Kind: Invoice", exact: true }).focus();
    await page.setViewportSize({ width: 1100, height: 800 });
    await settled(page);
    expect(await read(page)).toMatchObject({ folded: true, flowInert: true, overflow: false });
    expect((await read(page)).width).toBeGreaterThanOrEqual(420);
    expect(await page.locator(".k2-fbar-fold button").evaluate((element) => element === document.activeElement)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 800 });
    await settled(page);
    expect(await read(page)).toMatchObject({ folded: false, flowInert: false, overflow: false });
    expect(
      await page.getByRole("button", { name: "Kind: Invoice", exact: true }).evaluate((element) => element === document.activeElement),
    ).toBe(true);
  });
}, 30_000);

test("the supplied search ref stays on the connected input through fitting and resizing", async () => {
  await withPage(1440, async (page) => {
    for (const width of [1440, 1100, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await settled(page);
      expect(
        await page.evaluate(() => {
          const input = window.__filterSearchRef();
          input?.focus();
          return input?.isConnected && input === document.activeElement && input === document.querySelector(".k2-fbar input");
        }),
      ).toBe(true);
    }
  });
}, 30_000);

test("widening with the sheet open keeps its focus, then returns to a visible trigger", async () => {
  await withPage(1100, async (page) => {
    await page.locator(".k2-fbar-fold button").click();
    const sheet = page.getByRole("dialog");
    await sheet.waitFor({ state: "visible" });
    await page.setViewportSize({ width: 1440, height: 800 });
    await settled(page);
    expect(await sheet.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "hidden" });
    await page.locator(".k2-fbar-fold button").waitFor({ state: "visible" });
    expect(await page.locator(".k2-fbar-fold button").evaluate((element) => element === document.activeElement)).toBe(true);
  });
}, 30_000);
