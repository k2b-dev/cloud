import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-drop.client";

// A column that drops leaves with its width (test/v2-table-drop.client.tsx): in a narrow pane its `<col>` leaves too, so
// the cells after it keep their own widths, and the table needs only the widths of the columns that stay, so it does
// not scroll sideways for a column nobody sees. Before, the cells took the widths one column to their left (the name
// 120 px, the amount 200 px) and the table stayed as wide as all three. `TABLE_DROP_SHOTS=<dir>` keeps pictures.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
const shots = process.env.TABLE_DROP_SHOTS;

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-table-drop.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (page: Page) => {
  await page.route("http://table-drop.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    });
  });
  await page.goto("http://table-drop.test/");
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__k2Mounted === true);
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
};

/** The widths of the first row's shown cells by head, and whether the table is wider than its place. */
const layout = (page: Page) =>
  page.evaluate(() => {
    const table = document.querySelector<HTMLElement>(".k2-table")!;
    const scroll = document.querySelector<HTMLElement>(".k2-table-scroll")!;
    const heads = Array.from(table.querySelectorAll("th"), (head) => head.textContent?.trim() ?? "");
    const cells = Array.from(table.querySelectorAll("tbody tr:first-child td"));
    return {
      cells: Object.fromEntries(
        cells.flatMap((cell, index) =>
          getComputedStyle(cell).display === "none" ? [] : [[heads[index]!, Math.round(cell.getBoundingClientRect().width)]],
        ),
      ),
      table: Math.round(table.getBoundingClientRect().width),
      sideways: scroll.scrollWidth > scroll.clientWidth + 1,
    };
  });

for (const width of [1440, 390])
  test(`${width} px: ${width < 480 ? "a column that drops leaves with its width" : "every column keeps its width"}`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 600 } });
    page.setDefaultTimeout(3000);
    const errors = pageErrors(page);
    try {
      await open(page);
      const now = await layout(page);
      if (width < 480) expect(now.cells).toEqual({ Name: 200, Betrag: now.table - 200 });
      else expect(now.cells).toEqual({ Auftrag: 120, Name: 200, Betrag: now.table - 320 });
      expect(now.sideways).toBe(false);
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: join(shots, `table-drop-after-light-${width}.png`) });
        // before: the column's `<col>` stayed, and the table's least counted its width
        await page.evaluate(() => {
          for (const col of document.querySelectorAll(".k2-table col[data-drop]")) col.removeAttribute("data-drop");
          document.querySelector<HTMLElement>(".k2-table")!.style.removeProperty("--k2-table-least-narrow");
        });
        await settled(page);
        await page.screenshot({ path: join(shots, `table-drop-before-light-${width}.png`) });
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

test("opening a row shortcut narrows the sidebar and table without losing scroll or flashing a menu", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  try {
    await page.addInitScript(() => {
      window.__tableDetail = true;
    });
    await open(page);
    const pane = page.locator('[data-scroll-preserve="orders"]');
    const row = page.locator("tbody tr").nth(35);
    const action = row.locator("[data-row-action] button");
    expect(await page.locator("th:visible").count()).toBe(4);
    await row.scrollIntoViewIfNeeded();
    await row.hover();
    await settled(page);
    expect(await action.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(1);
    const before = await pane.evaluate((el) => el.scrollTop);
    expect(before).toBeGreaterThan(300);
    await page.evaluate(() => {
      const capture = () => {
        if (document.querySelector(".k2-pane[data-detail] .k2-bar-fold:not([hidden])")) document.body.dataset.flashed = "yes";
        requestAnimationFrame(capture);
      };
      requestAnimationFrame(capture);
    });
    expect(await action.getAttribute("aria-pressed")).toBe("false");
    const look = () => action.evaluate((el) => ({ color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor }));
    const off = await look();
    await action.click();
    expect(await action.getAttribute("aria-pressed")).toBe("true");
    await page.locator(".k2-pane[data-detail]").waitFor();
    await settled(page);
    const on = await look();
    expect(on.color).toBe(off.color);
    expect(on.background).not.toBe(off.background);
    expect(await page.locator(".k2-ws").getAttribute("data-collapsed")).toBe("");
    expect(await page.locator("th:visible").count()).toBe(3);
    expect(await page.locator("tbody tr").first().locator("td:visible").count()).toBe(4);
    expect(await page.locator(".k2-table-scroll").evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(await pane.evaluate((el) => el.scrollTop)).toBeCloseTo(before, 0);
    expect(await page.locator("body").getAttribute("data-flashed")).toBeNull();
    expect(
      await page
        .locator(".k2-tile-title")
        .evaluate((el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)),
    ).toBeCloseTo(2, 0);
    expect(new URL(page.url()).hash).toBe("");
    await page.getByRole("button", { name: "Close" }).click();
    await settled(page);
    expect(await page.locator(".k2-ws").getAttribute("data-collapsed")).toBeNull();
    expect(await pane.evaluate((el) => el.scrollTop)).toBeCloseTo(before, 0);
  } finally {
    await page.close();
  }
});

test("a phone tap on Inline text follows the row but its own link remains independent", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 720 }, hasTouch: true });
  try {
    await open(page);
    for (const [text, hash] of [
      ["Order address", "#related"],
      ["Customer", "#customer"],
    ] as const) {
      const box = await page.getByText(text, { exact: true }).boundingBox();
      if (!box) throw Error(text);
      await page.touchscreen.tap(box.x + 10, box.y + box.height / 2);
      await settled(page);
      expect(new URL(page.url()).hash).toBe(hash);
    }
  } finally {
    await page.close();
  }
});

test("middle clicks follow the row in a new tab, except on its own controls", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  try {
    await page.addInitScript(() => {
      window.__tableDetail = true;
      window.open = (address, target, features) => {
        document.body.dataset.tab = [String(address), target, features].join(" ");
        return null;
      };
    });
    await open(page);
    const row = page.locator("tbody tr").first();
    await row.hover();
    await row.locator("[data-row-action] button").click({ button: "middle" });
    expect(await page.locator("body").getAttribute("data-tab")).toBeNull();
    await row.locator("td").nth(1).click({ button: "middle" });
    const url = await row.locator("a.k2-row-open").evaluate((el) => el instanceof HTMLAnchorElement && el.href);
    expect(await page.locator("body").getAttribute("data-tab")).toBe(url + " _blank noopener");
    expect(new URL(page.url()).hash).toBe("");
  } finally {
    await page.close();
  }
});

test("the third filter takes the toolbar below the search and removal restores the short row", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 720 } });
  try {
    await page.addInitScript(() => {
      window.__tableDetail = true;
    });
    await open(page);
    const search = page.getByRole("searchbox", { name: "Search orders" });
    const filters = page.locator(".k2-fbar");
    const rect = async () => ({ search: (await search.boundingBox())!, filters: (await filters.boundingBox())! });
    const start = await rect();
    expect(start.filters.y).toBeGreaterThanOrEqual(start.search.y + start.search.height);
    expect(start.filters.width).toBeGreaterThan(900);
    await filters.locator(".k2-stmt").last().getByRole("button").last().click();
    await settled(page);
    expect(await filters.locator(".k2-stmt").count()).toBe(2);
    const end = await rect();
    expect(end.filters.x).toBeGreaterThanOrEqual(end.search.x + end.search.width);
  } finally {
    await page.close();
  }
});

test("two shipping filters wrap in a 336 px toolbar on desktop and stay beside each other when widened", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 720 } });
  try {
    await page.addInitScript(() => {
      window.__shippingFilters = true;
    });
    await open(page);
    const filters = page.locator(".k2-fbar");
    const chips = filters.locator(".k2-stmt");
    expect(await chips.count()).toBe(2);
    expect(await filters.getByRole("status").allTextContents()).toEqual(["12 Treffer"]);
    const boxes = () =>
      chips.evaluateAll((items) =>
        items.map((item) => {
          const { right, top, bottom } = item.getBoundingClientRect();
          return { right, top, bottom };
        }),
      );
    const [first, second] = await boxes();
    expect(second!.right).toBeLessThanOrEqual(336);
    expect(second!.top).toBeGreaterThanOrEqual(first!.bottom);
    expect(await filters.evaluate((bar) => bar.scrollWidth)).toBeLessThanOrEqual(336);
    await filters.evaluate((bar) => {
      bar.parentElement!.style.width = "800px";
    });
    await settled(page);
    const [wideFirst, wideSecond] = await boxes();
    expect(wideSecond!.top).toBe(wideFirst!.top);
    await page.setViewportSize({ width: 390, height: 720 });
    await filters.locator(".k2-fbar-phone-filter button").click();
    await page.getByRole("button", { name: /12 Treffer/ }).waitFor();
  } finally {
    await page.close();
  }
});
