import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-filter-head.client";
import { measureV2Layout } from "./testing";

// The filter line on the phone (mockup parity, coordinator 03.12.): while a filter is set it shows the statements with
// their ×, then "+ Filter", the order and the menu "Ansicht"; the filter count is the way into the sheet only where the
// statements have no room. The grouping lives in "Ansicht" on the phone, beside the order. "Zurücksetzen" and the
// removal of the last filter keep the saved view the list stands on. With K2_FILTER_SHOTS set to a folder, each case
// leaves its picture there.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";
const shots = process.env.K2_FILTER_SHOTS;
// for the pictures only: the built fonts, so the symbols (×, +, the sliders) show as people see them
const dist = resolve(import.meta.dir, "../../dist");
const fonts = shots
  ? readFileSync(join(dist, "onest.css"), "utf8").replaceAll("./fonts/", "http://filter-phone.test/fonts/") +
    readFileSync(join(dist, "tabler.css"), "utf8").replace(/\.\/(tabler-icons-[\w-]+\.woff2)(\?[^)]*)?/, "http://filter-phone.test/$1")
  : "";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-filter-head.client.tsx", "dom"), launchBrowser()]);
  if (shots) mkdirSync(shots, { recursive: true });
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (search: string, width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 700 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  await page.route("http://filter-phone.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/fonts/") || path.startsWith("/tabler-icons"))
      return route.fulfill({ body: readFileSync(join(dist, `.${path}`)) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}${fonts}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    });
  });
  try {
    await page.goto(`http://filter-phone.test/karten${search}`);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
  await page.screenshot({ path: join(shots, `${name}.png`), clip: { x: 0, y: 0, width: page.viewportSize()!.width, height: 220 } });
};

/** What the line shows: the statements, the filter count, "+ Filter", the order, the grouping and "Ansicht". */
const line = (page: Page) =>
  page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>(".k2-fbar")!;
    const shown = (element: Element | null) =>
      element instanceof HTMLElement && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
    const parts = (selector: string) => [...bar.querySelectorAll<HTMLElement>(selector)].filter(shown);
    // what a control says: its words, or the name of a symbol without words
    const words = (selector: string) =>
      parts(selector).map((element) => element.textContent?.replace(/\s+/g, " ").trim() || element.getAttribute("aria-label"));
    const edge = bar.getBoundingClientRect();
    return {
      statements: words(".k2-fbar-item .k2-stmt"),
      removable: words(".k2-fbar-item .k2-stmt-x").length,
      count: words(":scope > .k2-btn"),
      add: words(".k2-fbar-add .k2-btn"),
      order: words(":is(.k2-fbar-order, .k2-fbar-tail .k2-order) .k2-btn"),
      view: words(":is(.k2-fbar-view, .k2-fbar-more) .k2-btn").length,
      // a part that stands, whole or in part, outside the line: the line scrolls or cuts it
      overflow: parts(".k2-fbar-item, :scope > .k2-btn, .k2-fbar-add .k2-btn, .k2-btn").some((part) => {
        const box = part.getBoundingClientRect();
        return box.left < edge.left - 1 || box.right > edge.right + 1;
      }),
    };
  });

test("390: one filter shows its statement with ×, then '+ Filter' and the order, and no count beside it", async () => {
  await withPage("?tag=a", 390, async (page) => {
    await shoot(page, "ein-filter-390");
    const found = await line(page);
    // "+ Filter" stands with its word, or as its symbol where the line is tight; its name stays "Filter" either way
    expect(found).toMatchObject({ statements: ["Tag ist Werkstatt"], removable: 1, count: [], overflow: false });
    expect(found.add).toHaveLength(1);
    await page.getByRole("button", { name: "Filter", exact: true }).first().waitFor({ state: "visible" });
    expect(found.order).toEqual(["Fällig ↑"]);
    // its × removes it, and the bar is quiet again; the focus goes on to the filter button that shows
    await page.getByRole("button", { name: "Filter Tag entfernen" }).click();
    await page.waitForFunction(() => !location.search.includes("tag="));
    await page.waitForFunction(() => {
      const active = document.activeElement;
      return active instanceof HTMLElement && active.closest(".k2-fbar") !== null && active.getClientRects().length > 0;
    });
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Filter");
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
  });
}, 30_000);

for (const [width, search] of [
  [390, "?status=done&tag=a&prio=high"],
  [320, "?tag=a&prio=high"],
  [600, "?status=done&tag=a&prio=high"],
] as const)
  test(`${width}: several filters stand as statements or, where they have no room, as the count alone, never both`, async () => {
    await withPage(search, width, async (page) => {
      await shoot(page, `viele-filter-${width}`);
      const found = await line(page);
      const filters = search.split("&").length;
      // one way into the filters, in one line without sideways scrolling
      if (found.count.length) {
        expect(found).toMatchObject({ statements: [], add: [], count: [`Filter${filters}`] });
      } else {
        expect(found.statements).toHaveLength(filters);
        expect(found.add).toHaveLength(1);
      }
      expect(found.overflow).toBe(false);
      expect(found.order).toEqual(["Fällig ↑"]);
    });
  }, 30_000);

test("320: three filters that cannot stand side by side open the sheet from their count", async () => {
  await withPage("?status=done&tag=a&prio=high", 320, async (page) => {
    const found = await line(page);
    expect(found).toMatchObject({ statements: [], count: ["Filter3"], overflow: false });
    await page.getByRole("button", { name: /^Filter\s*3$/ }).click();
    await page.getByRole("dialog").getByText("Tag", { exact: true }).first().waitFor({ state: "visible" });
  });
  // the pictures, apart from the checks: the line as measured, and its first picture as the server sends it
  await withPage("?status=done&tag=a&prio=high", 320, async (page) => {
    if (shots) {
      // the line as the bar measured it, then its first picture as the server sends it: a copy without the measure's
      // marks stands in the bar's place for the picture (nothing measures a copy)
      await shoot(page, "gemessen-320");
      await page.evaluate(() => {
        const bar = document.querySelector<HTMLElement>(".k2-fbar")!;
        const copy = bar.cloneNode(true) as HTMLElement;
        copy.removeAttribute("data-tight");
        copy.removeAttribute("data-crowded");
        bar.style.display = "none";
        bar.after(copy);
      });
      await shoot(page, "erste-darstellung-320");
      await page.evaluate(() => {
        const bars = document.querySelectorAll<HTMLElement>(".k2-fbar");
        bars[1]?.remove();
        bars[0]!.style.display = "";
      });
    }
  });
}, 30_000);

for (const search of ["?group=tag&tag=a", "?group=tag"])
  test(`390: the grouping waits in 'Ansicht' beside the order (${search})`, async () => {
    await withPage(search, 390, async (page) => {
      await shoot(page, `gruppe-${search.includes("tag=a") ? "filter" : "ruhig"}-390`);
      const found = await line(page);
      // the grouping is not in the line; "Ansicht" holds it (and, in a quiet line, what else has no room there)
      expect(found.order.some((words) => /Tag|Gruppen/.test(words ?? ""))).toBe(false);
      if (search.includes("tag=a")) expect(found.order).toEqual(["Fällig ↑"]);
      expect(found.view).toBe(1);
      await page.locator(".k2-fbar :is(.k2-fbar-view, .k2-fbar-more) .k2-btn").filter({ visible: true }).first().click();
      await page.getByRole("menuitemradio", { name: /Tag/ }).first().waitFor({ state: "visible" });
    });
  }, 30_000);

test("1440: 'Zurücksetzen' and the removal of the last filter keep the saved view", async () => {
  await withPage("?view=mine&tag=a&prio=high", 1440, async (page) => {
    await page.getByRole("button", { name: "Zurücksetzen" }).click();
    await page.waitForFunction(() => !location.search.includes("tag="));
    expect(new URLSearchParams(await page.evaluate(() => location.search)).get("view")).toBe("mine");
  });
  await withPage("?view=mine&tag=a", 1440, async (page) => {
    await page.getByRole("button", { name: "Filter Tag entfernen" }).click();
    await page.waitForFunction(() => !location.search.includes("tag="));
    expect(new URLSearchParams(await page.evaluate(() => location.search)).get("view")).toBe("mine");
  });
}, 30_000);

test("390: a list without a filter keeps its quiet line", async () => {
  await withPage("", 390, async (page) => {
    await shoot(page, "ohne-filter-390");
    const found = await line(page);
    // the quiet line's one way into the filters is the funnel's symbol; nothing is set, so no statement stands there
    expect(found).toMatchObject({ statements: [], count: ["Filter"], overflow: false });
  });
}, 30_000);

for (const [width, search] of [
  [390, ""],
  [320, ""],
  [390, "?_bare"],
] as const)
  test(`${width}: without a filter the way to the filters is the funnel's symbol at the end of its row (${search || "own line"})`, async () => {
    await withPage(search, width, async (page) => {
      const found = await page.evaluate(() => {
        const button = [...document.querySelectorAll<HTMLElement>(".k2-fbar > .k2-btn")].find(
          (element) => element.getClientRects().length > 0,
        )!;
        const box = button.getBoundingClientRect();
        const row = [...document.querySelectorAll<HTMLElement>('[data-slot="head"] .k2-btn, [data-slot="head"] .k2-fbar-results')]
          .filter((element) => element.getClientRects().length > 0 && element !== button)
          .map((element) => element.getBoundingClientRect())
          .filter((other) => Math.abs(other.top + other.height / 2 - (box.top + box.height / 2)) < 4);
        return {
          name: button.getAttribute("aria-label"),
          words: button.textContent?.trim(),
          icon: button.querySelector<HTMLElement>(".k2-icon")?.dataset.name,
          iconOnly: button.hasAttribute("data-icon-only"),
          // what stands right of it in its row: only the head's own deeds
          after: row.filter((other) => other.left >= box.right - 1).length,
          before: row.filter((other) => other.right <= box.left + 1).length,
        };
      });
      expect([found.name, found.words, found.icon, found.iconOnly]).toEqual(["Filter", "", "filter", true]);
      if (search === "?_bare") expect(found.after).toBe(1);
      else expect(found.after).toBeLessThanOrEqual(1);
      await shoot(page, `ohne-filter-${search ? "kopf" : "zeile"}-${width}`);
    });
  }, 30_000);
