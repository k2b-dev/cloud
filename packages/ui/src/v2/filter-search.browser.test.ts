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
const fonts = ["onest.css", "plex.css", "tabler.css"].map((name) => readFileSync(resolve(dist, name), "utf8")).join("\n");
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
  hasTouch = false,
) => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch });
  page.setDefaultTimeout(2500);
  const errors = pageErrors(page);
  await page.route("http://filter-search.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/fonts/") || /^\/tabler-icons-[a-f0-9]+\.woff2$/.test(path))
      return route.fulfill({ body: readFileSync(resolve(dist, `.${path}`)) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${fonts}${css}html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${regression ? regressionMarkup : markup}</div></body></html>`,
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

// A phone browser zooms into a page when a field with smaller text takes the focus.
for (const [width, hasTouch, size] of [
  [1440, false, "14px"],
  [390, true, "16px"],
] as const)
  test(`${width}: the search field has ${size} text`, async () => {
    await withPage(
      width,
      async (page) => {
        const field = page.locator(".k2-fbar-search input");
        expect(await field.evaluate((element) => getComputedStyle(element).fontSize)).toBe(size);
      },
      undefined,
      false,
      hasTouch,
    );
  });

test("adding a field on desktop wraps whole statements and keeps the editor accessible", async () => {
  await withPage(
    1024,
    async (page) => {
      await page.locator(".k2-fbar-add button").click();
      await page.getByRole("menuitem", { name: "Additional delivery instructions" }).click();
      await page.getByRole("option", { name: "Collect at workshop" }).click();
      await page.keyboard.press("Escape");
      await page.locator(".k2-fbar-flow").getByText("Collect at workshop").first().waitFor();
      expect(await page.getByRole("dialog").count()).toBe(0);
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
    const main = root.getBoundingClientRect();
    const shown = buttons.filter((button) => {
      const box = button.getBoundingClientRect();
      return box.width > 0 && box.top >= main.top && box.bottom <= main.bottom;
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
      headBorder: getComputedStyle(root.closest(".k2-pane")!.querySelector('[data-slot="head"] > .k2-bar')!).borderBottomWidth,
      visible: shown.map((button) => button.textContent?.trim()),
      heights: shown.map((button) => button.getBoundingClientRect().height),
      folded: root.querySelector(".k2-fbar-fold")!.getBoundingClientRect().width > 0,
      flowTop: root.querySelector(".k2-fbar-flow")!.getBoundingClientRect().top,

      quickVisible: getComputedStyle(quick).display !== "none" && quick.getBoundingClientRect().width > 0,
      quickTop: quick.getBoundingClientRect().top,
      searchBottom: box.bottom,
      overflow: root.scrollWidth > root.clientWidth + 1,
    };
  });

for (const width of [375, 390, 768, 1023, 1024, 1440])
  test(`${width}: five worded filters wrap below search or use the phone sheet, with the approved control sizes and no hairlines`, async () => {
    await withPage(width, async (page) => {
      const state = await read(page);
      expect(state).toMatchObject({
        preferred: 420,
        height: width < 1024 ? 44 : 36,
        // 16 px on a phone, so Safari does not zoom into the page when the field takes the focus
        font: width < 1024 ? "16px" : "14px",
        inner: "12px",
        border: "0px/0px",
        headBorder: "0px",
        quickVisible: true,
        overflow: false,
      });
      expect(state.top).toBe(width < 1024 ? "12px" : "20px");
      expect(state.bottom).toBe(width < 1024 ? "8px" : "12px");
      if (width >= 1024) {
        expect(state.flowTop).toBeGreaterThanOrEqual(state.searchBottom + 8);
        expect(state.folded).toBe(false);
        expect(state.visible).toEqual(["Kind: Invoice", "Status: Open", "Owner: Mira", "Year: 2026", "Place: North"]);
        expect(state.heights).toEqual([36, 36, 36, 36, 36]);
      } else {
        expect(state.folded).toBe(true);

        expect(state.visible).toEqual([]);
      }
      if (width < 1024) {
        expect(state.width).toBe(width - 32);
        expect(state.quickTop).toBeGreaterThanOrEqual(state.searchBottom + 8);
        const dropdown = await page.locator(".k2-fbar-fold > .k2-btn").boundingBox();
        expect(dropdown!.height).toBe(state.height);
      } else expect(state.width).toBe(420);
      if (process.env.FILTER_SEARCH_SHOTS) {
        mkdirSync(process.env.FILTER_SEARCH_SHOTS, { recursive: true });
        for (const colorScheme of ["dark", "light"] as const) {
          await page.evaluate((theme) => document.body.setAttribute("data-theme", theme), colorScheme);
          await page.screenshot({ path: resolve(process.env.FILTER_SEARCH_SHOTS, `search-${width}-${colorScheme}.png`) });
        }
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
        await page.locator(".k2-fbar-flow").waitFor({ state: width >= 1024 ? "visible" : "hidden" });
      },
    );
  }, 30_000);

test("a draft stays beside the search until a value is set, and reset keeps the text", async () => {
  await withPage(1440, async (page) => {
    await page.getByRole("searchbox").fill("oak");
    await page.locator(".k2-fbar-reset button").click();
    const flow = page.locator(".k2-fbar-flow");
    expect(await page.getByRole("searchbox").inputValue()).toBe("oak");
    expect(await page.locator(".k2-fbar-reset").count()).toBe(0);
    await flow.locator(".k2-fbar-add button").click();
    await page.getByRole("menuitem", { name: "Invoice date" }).click();
    expect(await page.locator(".k2-stmt[data-draft]:not([data-button])").count()).toBe(1);
    await settled(page);
    expect((await read(page)).flowTop).toBeLessThan((await read(page)).searchBottom);
    await page.getByText("Last seven days", { exact: true }).click();
    expect(await page.locator(".k2-stmt[data-draft]:not([data-button])").count()).toBe(1);
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await settled(page);
    expect((await read(page)).flowTop).toBeGreaterThan((await read(page)).searchBottom);
    // A previous visit included the date filter. Removing it replaces only this visit.
    const visits = await page.evaluate(() => {
      history.pushState(history.state, "", location.href);
      return history.length;
    });
    await flow.locator(".k2-stmt-x").click();
    await settled(page);
    expect((await read(page)).flowTop).toBeLessThan((await read(page)).searchBottom);
    expect(await page.getByRole("searchbox").inputValue()).toBe("oak");
    expect(await page.evaluate(() => history.length)).toBe(visits);
    await page.goBack();
    await page.locator(".k2-fbar[data-filtered]").waitFor();
    await settled(page);
    expect((await read(page)).flowTop).toBeGreaterThan((await read(page)).searchBottom);
  });
}, 30000);

for (const paneWidth of [400, 600])
  test(`${paneWidth}: a narrow desktop pane keeps the search room and the server's table position`, async () => {
    let before: number | undefined;
    await withPage(
      1440,
      async (page) => {
        expect(await page.locator(".k2-table").evaluate((element) => element.getBoundingClientRect().top)).toBe(before!);
        const state = await read(page);
        expect(state).toMatchObject({ folded: false, overflow: false });
        expect(state.width).toBe(Math.min(state.preferred, state.available));
        expect(state.visible.length).toBe(5);
        expect(state.flowTop).toBeGreaterThan(state.searchBottom);
        expect(
          await page
            .locator(".k2-fbar-flow > *")
            .evaluateAll((items) => new Set(items.map((item) => item.getBoundingClientRect().top)).size),
        ).toBeGreaterThan(1);
      },
      async (page) => {
        await page.addStyleTag({ content: `#root{right:auto;width:${paneWidth}px}.k2-fbar-tail{width:220px}` });
        before = await page.locator(".k2-table").evaluate((element) => element.getBoundingClientRect().top);
      },
    );
  }, 30_000);

for (const width of [375, 1023])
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

test("resizing through the phone breakpoint folds filters, preserves focus, then brings the field buttons back", async () => {
  await withPage(1440, async (page) => {
    await page.getByRole("button", { name: "Kind: Invoice", exact: true }).focus();
    await page.setViewportSize({ width: 1023, height: 800 });
    await settled(page);
    expect(await read(page)).toMatchObject({ folded: true, overflow: false });
    expect((await read(page)).width).toBeGreaterThanOrEqual(420);
    expect(await page.locator(".k2-fbar-fold button").evaluate((element) => element === document.activeElement)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 800 });
    await settled(page);
    expect(await read(page)).toMatchObject({ folded: false, overflow: false });
    expect(
      await page.getByRole("button", { name: "Kind: Invoice", exact: true }).evaluate((element) => element === document.activeElement),
    ).toBe(true);
  });
}, 30_000);

test("slash reaches the list search and stays a character while typing", async () => {
  await withPage(1440, async (page) => {
    await page.keyboard.press("/");
    const field = page.getByRole("searchbox");
    expect(await field.evaluate((input) => document.activeElement === input)).toBe(true);
    await page.keyboard.press("/");
    expect(await field.inputValue()).toBe("/");
  });
});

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
  await withPage(1023, async (page) => {
    await page.locator(".k2-fbar-fold button").click();
    const sheet = page.getByRole("dialog");
    await sheet.waitFor({ state: "visible" });
    await page.setViewportSize({ width: 1440, height: 800 });
    await settled(page);
    expect(await sheet.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.closest(".k2-fbar-flow"));
  });
}, 30_000);

for (const width of [375, 1024])
  test(`${width}: distinguish pending, unavailable and zero counts without showing old results`, async () => {
    await withPage(width, async (page) => {
      for (const [term, expected] of [
        ["pending", "Counting matches…"],
        ["failed", "Count unavailable"],
        ["empty", "0 orders"],
      ] as const) {
        await page.getByRole("searchbox").fill(term);
        if (width < 1024) {
          await page.locator(".k2-fbar-fold button").click();
          const dialog = page.getByRole("dialog");
          await dialog.getByText(term === "empty" ? "Show 0 orders" : expected, { exact: true }).waitFor();
          expect(await dialog.getByText("Show 3 orders").count()).toBe(0);
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
        } else expect(await page.locator(".k2-fbar-results").innerText()).toBe(expected);
      }
    });
  }, 30000);

test("a list with a separate count names the phone action without adding a second visible count", async () => {
  await withPage(1180, async (page) => {
    await page.getByRole("searchbox").fill("sheet");
    expect(await page.locator(".k2-fbar-results").count()).toBe(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(".k2-fbar-fold button").click();
    await page.getByRole("dialog").getByRole("button", { name: "Show 2 orders" }).waitFor();
  });
}, 30_000);

test("a category search keeps its ancestors and counts, and a branch replaces individual children", async () => {
  await withPage(1180, async (page) => {
    await page.locator(".k2-fbar-add button").click();
    await page.getByRole("menuitem", { name: "Category" }).click();
    const search = page.getByRole("searchbox", { name: "Search Category" });
    await search.fill("vas");
    const tree = page.getByRole("group", { name: "Category", exact: true });
    expect(await tree.getByRole("checkbox").count()).toBe(3);
    const vases = tree.getByRole("checkbox", { name: /Vases.*7/ });
    await vases.focus();
    await page.keyboard.press("Space");
    expect(await vases.isChecked()).toBe(true);
    await search.fill("");
    const home = tree.getByRole("checkbox", { name: /Home.*15/ });
    expect(await home.evaluate((el) => el instanceof HTMLInputElement && el.indeterminate)).toBe(true);
    await home.check();
    expect(await vases.isDisabled()).toBe(true);
    expect(await vases.isChecked()).toBe(true);
    await page.keyboard.press("Escape");
    expect(await page.locator(".k2-fbar-flow").textContent()).toContain("Home");
    expect(await page.locator(".k2-fbar-flow").textContent()).not.toContain("Vases");
    await page.locator(".k2-fbar-add button").click();
    await page.getByRole("menuitem", { name: "Bids" }).click();
    await page.getByRole("button", { name: "is 0", exact: true }).click();
    await page.keyboard.press("Escape");
    expect(await page.locator(".k2-fbar-flow").textContent()).toContain("Bids is 0");
  });
}, 30000);
