import { afterAll, beforeAll, expect, test } from "bun:test";
import type axeCore from "axe-core";
import type { Browser, Page } from "playwright";
import type { states } from "../../skills/k2b-ui/recipes/article-table";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle } from "../../test/v2-behavior/harness";
import { describeV2Page, measureV2Layout } from "./testing";

const css = await Bun.file(`${import.meta.dir}/v2.css`).text();
declare global {
  interface Window {
    axe?: typeof axeCore;
  }
}
let browser: Browser;
let bundle: string;
beforeAll(async () => {
  [bundle, browser] = await Promise.all([demoBundle("../v2-article-table"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

async function mount(page: Page) {
  await page.addScriptTag({ content: bundle });
  await page.waitForFunction(() => window.__mounted);
  await settled(page);
}

async function example(scene: keyof typeof states | "", exercise: (page: Page) => Promise<void>, width = 1440) {
  const page = await browser.newPage({ viewport: { width, height: 720 }, hasTouch: width < 1024, reducedMotion: "reduce" });
  page.setDefaultTimeout(6000);
  const errors = pageErrors(page);
  try {
    await page.route("https://example.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}
        html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }
        .ti { display: inline-block; width: 1em; height: 1em; }
        </style></head><body class="k2-ui" data-theme="${width < 1024 ? "dark" : "light"}"><div id="root"></div></body></html>`,
      }),
    );
    await page.goto(`https://example.test/recipe?state=${scene}`);
    await mount(page);
    await exercise(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}

for (const width of [1440, 700, 390, 320]) {
  test(`article list at ${width} px`, () =>
    example(
      "",
      async (page) => {
        const outline = await describeV2Page(page, "#root");
        expect(outline).not.toContain("Problems");
        expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
        const columns = (await page.getByRole("columnheader").allTextContents()).filter(Boolean);
        expect(columns).toEqual(
          width < 660
            ? []
            : width === 700
              ? ["Artikel", "Stand", "Aktionen"]
              : ["Artikel", "Einliefernde", "Einlieferung", "Ort", "Stand", "Ende", "Preis", "Aktionen"],
        );
        const head = page.locator('[data-slot="head"] > [data-k2-part="Bar"]');
        const title = head.getByText("Artikel", { exact: true });
        const tabs = head.getByRole("navigation", { name: "Stand" });
        const titleBox = await title.boundingBox();
        const tabBox = await tabs.boundingBox();
        if (!titleBox || !tabBox) throw new Error("Missing title or article views");
        expect(await title.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
        if (width < 600) {
          expect(tabBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height);
          expect(tabBox.height).toBeGreaterThanOrEqual(44);
          expect(tabBox.x).toBeCloseTo(titleBox.x, 0);
          await head.getByRole("button", { name: /Sortierung/ }).waitFor();
        } else {
          expect(tabBox.y).toBeLessThan(titleBox.y + titleBox.height);
          expect(tabBox.x).toBeGreaterThan(titleBox.x + titleBox.width);
        }
        await tabs.getByRole("button", { name: /Alle.*156/ }).waitFor();
        if (width >= 390) await tabs.getByRole("button", { name: /Verkauft.*22/ }).waitFor();
        if (width === 700) await head.getByRole("button", { name: "Spalten", exact: true }).waitFor();
      },
      width,
    ));
}

for (const width of [320, 390, 700]) {
  test(`list and tile choices have separate 44 px touch targets at ${width} px`, () =>
    example(
      "",
      async (page) => {
        const head = page.locator('[data-slot="head"] > [data-k2-part="Bar"]');
        const views = head.getByRole("group", { name: "Ansicht" });
        const list = views.getByRole("button", { name: "Liste" });
        const tiles = views.getByRole("button", { name: "Kacheln" });
        const hits = await head.evaluate((bar) => {
          return [...bar.querySelectorAll("button[aria-pressed]")].map((button) => {
            const rect = button.getBoundingClientRect();
            const x = rect.x + rect.width / 2;
            const y = rect.y + rect.height / 2;
            return [-21, 21].every(
              (d) => button.contains(document.elementFromPoint(x + d, y)) && button.contains(document.elementFromPoint(x, y + d)),
            );
          });
        });
        expect(hits).toEqual([true, true]);
        expect(await list.getAttribute("aria-pressed")).toBe("true");
        await tiles.tap();
        await page.locator('[data-k2-part="Tiles"]').waitFor();
        expect(await tiles.getAttribute("aria-pressed")).toBe("true");
        await list.tap();
        await article(page, "A-8248").waitFor();
        expect(await list.getAttribute("aria-pressed")).toBe("true");
      },
      width,
    ));
}

test("the column menu remains usable between the phone list and the wide filter bar", () =>
  example(
    "",
    async (page) => {
      const columns = page.getByRole("button", { name: "Spalten", exact: true });
      await columns.tap();
      await page.getByRole("checkbox", { name: "Ort", exact: true }).check();
      await button(page, "Fertig").tap();
      const place = page.getByRole("columnheader", { name: /Ort/ });
      await place.waitFor();
      await page.setViewportSize({ width: 820, height: 720 });
      await settled(page);
      await columns.tap();
      await page.getByRole("checkbox", { name: "Ort", exact: true }).uncheck();
      await button(page, "Fertig").tap();
      await place.waitFor({ state: "hidden" });
      await page.setViewportSize({ width: 700, height: 720 });
      await settled(page);
      await columns.tap();
      expect(await page.getByRole("checkbox", { name: "Ort", exact: true }).isChecked()).toBe(false);
    },
    700,
  ));

async function checkRoles(page: Page) {
  await page.addScriptTag({ path: Bun.resolveSync("axe-core/axe.min.js", import.meta.dir) });
  const problems = await page.evaluate(async () => {
    const { violations } = await window.axe!.run(document, {
      runOnly: ["empty-table-header", "aria-required-children", "aria-required-parent"],
    });
    return violations.map(({ id, nodes }) => [id, nodes.map((node) => node.target)]);
  });
  expect(problems).toEqual([]);
}

test("the column for row actions has a localized name and no header is empty", () =>
  example("", async (page) => {
    await checkRoles(page);
    expect(await page.getByRole("columnheader", { name: "Aktionen", exact: true }).count()).toBe(1);
  }));

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const check = (page: Page, id: string) => page.getByRole("checkbox", { name: new RegExp(id) });
const article = (page: Page, id: string) => page.locator(`a[href$="/artikel/${id}"]:visible`);
const retry = (page: Page) => button(page, "Erneut versuchen");

for (const scene of ["grouped", "readOnly"] as const) {
  test(`two-line articles keep the virtual row height with and without selection: ${scene}`, () =>
    example(scene, async (page) => {
      const rows = page.locator("tbody > tr[data-virtual-index]").filter({ has: page.locator('a[href*="/artikel/"]') });
      await rows.first().waitFor();
      expect((await rows.getByRole("checkbox").count()) > 0).toBe(scene === "grouped");
      const heights = await rows.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().height));
      expect([...new Set(heights)]).toEqual([52]);
    }));
}

test("the article table keeps its focus, rows and address until the latest sort has arrived", () =>
  example("", async (page) => {
    const table = page.getByRole("table", { name: "Artikel" });
    const rows = () => table.locator('tbody a[href^="#/artikel/"]').evaluateAll((links) => links.map((link) => link.getAttribute("href")));
    const header = (name: string) => table.getByRole("button", { name, exact: true });
    const before = await rows();
    expect(before.length).toBeGreaterThan(1);
    const url = page.url();
    const original = await table.locator("th[aria-sort]").textContent();
    const scroll = page.locator(".k2-table-scroll");
    await scroll.evaluate((node) => node.scrollTo(0, 120));
    await settled(page);
    const visible = await rows();
    const held = await table.locator("tbody tr[data-virtual-index]").first().elementHandle();
    await page.clock.install({ time: new Date("2026-03-02T09:00:00Z") });
    await page.clock.pauseAt(new Date("2026-03-02T09:01:00Z"));
    await header("Preis").press("Enter");
    expect(await held!.evaluate((row) => row.isConnected)).toBe(true);
    expect(await rows()).toEqual(visible);
    expect(await table.locator("th[aria-sort]").textContent()).toBe(original);
    expect(await header("Preis").getAttribute("aria-busy")).toBe("true");
    await page.clock.runFor(60);
    await header("Einlieferung").press("Enter");
    await page.clock.runFor(60);
    await page.keyboard.press("Enter");
    await page.clock.runFor(80);
    expect(page.url()).toBe(url);
    expect(await rows()).toEqual(visible);
    expect(await scroll.evaluate((node) => node.scrollTop)).toBe(120);
    expect(await table.locator("th[aria-sort]").textContent()).toBe(original);
    expect(await header("Einlieferung").evaluate((node) => node === document.activeElement)).toBe(true);
    expect(await table.locator("[data-sorting], tr[data-loading]").count()).toBe(0);
    await page.clock.runFor(30);
    await page.clock.resume();
    await page.waitForURL((url) => url.searchParams.get("sort") === "consignment.desc");
    await settled(page);
    expect(await table.locator('th[aria-sort="descending"]').textContent()).toBe("Einlieferung");
    expect(await rows()).not.toEqual(visible);
    expect(await header("Einlieferung").evaluate((node) => node === document.activeElement)).toBe(true);
    expect(await table.locator('thead [aria-busy="true"]').count()).toBe(0);
  }));

test("a sort that interrupts paging holds the visible end of the last loaded page", () =>
  example("", async (page) => {
    const scroll = page.locator(".k2-table-scroll");
    await page.clock.install({ time: new Date("2026-03-02T09:00:00Z") });
    await page.clock.pauseAt(new Date("2026-03-02T09:01:00Z"));
    await scroll.evaluate((node) => node.scrollTo(0, node.scrollHeight));
    await page.clock.runFor(64);
    const offset = await scroll.evaluate((node) => node.scrollTop);
    expect(offset).toBeGreaterThan(200);
    await page.getByRole("columnheader", { name: /Preis/ }).getByRole("button").press("Enter");
    await page.clock.runFor(64);
    expect(await scroll.evaluate((node) => node.scrollTop)).toBe(offset);
    await page.clock.runFor(450);
    await page.clock.resume();
    await page.waitForURL((url) => url.searchParams.get("sort") === "amount.desc");
    expect(await page.locator("th[aria-sort]").textContent()).toBe("Preis");
  }));

test("a failed article sort keeps the confirmed page available for a retry", () =>
  example("sortError", async (page) => {
    const table = page.getByRole("table", { name: "Artikel" });
    const sort = table.getByRole("button", { name: "Preis", exact: true });
    const first = table.locator('a[href^="#/artikel/"]').first();
    const original = await first.getAttribute("href");
    const url = page.url();
    await page.clock.install({ time: new Date("2026-03-02T09:00:00Z") });
    await page.clock.pauseAt(new Date("2026-03-02T09:01:00Z"));
    await sort.press("Enter");
    await page.clock.runFor(250);
    expect(await sort.getAttribute("data-sorting")).toBe("");
    expect(await first.getAttribute("href")).toBe(original);
    await page.clock.runFor(200);
    await page.clock.resume();
    await retry(page).waitFor();
    expect(await first.getAttribute("href")).toBe(original);
    expect(await sort.getAttribute("aria-busy")).toBeNull();
    expect(await sort.evaluate((node) => node === document.activeElement)).toBe(true);
    expect(await table.locator("th[aria-sort]").textContent()).toBe("Ende");
    expect(page.url()).toBe(url);
    await retry(page).press("Enter");
    await page.waitForURL((url) => url.searchParams.get("sort") === "amount.desc");
    expect(await table.locator("th[aria-sort]").textContent()).toBe("Preis");
    expect(await first.getAttribute("href")).not.toBe(original);
    expect(await retry(page).count()).toBe(0);
  }));

test("a new article search removes the previous rows immediately and supersedes the sort", () =>
  example("", async (page) => {
    const table = page.getByRole("table", { name: "Artikel" });
    await page.clock.install({ time: new Date("2026-03-02T09:00:00Z") });
    await page.clock.pauseAt(new Date("2026-03-02T09:01:00Z"));
    await table.getByRole("button", { name: "Preis", exact: true }).press("Enter");
    await page.clock.runFor(50);
    await page.getByRole("searchbox").fill("A-8248");
    expect(await page.locator('a[href^="#/artikel/"]').count()).toBe(0);
    await page.clock.runFor(60);
    expect(await page.locator('a[href^="#/artikel/"]').count()).toBe(0);
    await page.clock.runFor(60);
    await page.clock.resume();
    await article(page, "A-8248").waitFor();
    expect(await table.locator('a[href^="#/artikel/"]').count()).toBe(1);
    expect(new URL(page.url()).searchParams.get("q")).toBe("A-8248");
  }));

test(
  "loaded selection, all results and one exception survive new pages, sorting and the switch to tiles",
  () =>
    example("", async (page) => {
      await page.getByRole("checkbox", { name: "Alle geladenen Artikel auswählen" }).click();
      await button(page, "Alle 156 wählen").click();
      await page.getByText("Alle 156 ausgewählt").waitFor();
      await check(page, "A-8248").uncheck();
      await page.getByText("155 ausgewählt").waitFor();
      await page.getByRole("columnheader", { name: /Preis/ }).getByRole("button").click();
      await page.locator('th[aria-sort="descending"]').filter({ hasText: "Preis" }).waitFor();
      await button(page, "Kacheln").click();
      await page.getByRole("list", { name: "Artikel" }).waitFor();
      expect(await page.getByRole("checkbox").first().isChecked()).toBe(true);
      await button(page, "Ort ändern").click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("Galerie").click();
      await dialog.getByRole("button", { name: "Ort ändern" }).click();
      await page.getByText(/Ort für 155 Artikel/).waitFor();
      await button(page, "Liste").click();
      const search = page.getByRole("searchbox");
      await search.fill("A-8248");
      await article(page, "A-8248").waitFor();
      expect(await page.getByRole("cell", { name: "Halle 1" }).count()).toBe(1);
      await search.fill("A-8100");
      await article(page, "A-8100").waitFor();
      expect(await page.getByRole("cell", { name: "Galerie" }).count()).toBe(1);
    }),
  15000,
);

test(
  "returns have independent toggle and link targets, Back keeps the view, folds and selection",
  () =>
    example("returns", async (page) => {
      const toggle = button(page, "Anton Keller");
      const link = page.getByRole("link", { name: "Anton Keller" });
      await toggle.press("Enter");
      await button(page, "Kacheln").click();
      expect(await toggle.getAttribute("aria-expanded")).toBe("false");
      await page.getByRole("checkbox").first().press("Space");
      await page.getByText("1 ausgewählt", { exact: true }).waitFor();
      await checkRoles(page);
      await link.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Retouren an Anton Keller" });
      await dialog.waitFor();
      await dialog.getByRole("table").waitFor();
      await button(page, "Zurück zu allen Retouren").click();
      await dialog.waitFor({ state: "hidden" });
      expect(await toggle.getAttribute("aria-expanded")).toBe("false");
      expect(await page.getByRole("checkbox").first().isChecked()).toBe(true);
      await toggle.press("Space");
      await button(page, "Liste").click();
      expect(await toggle.getAttribute("aria-expanded")).toBe("true");
    }),
  15000,
);

test(
  "a failed continuation retries the same cursor across a group of 19 with one heading",
  () =>
    example("pageError", async (page) => {
      const head = page.getByRole("row").filter({ has: button(page, "Anton Keller") });
      await retry(page).waitFor();
      expect(await head.textContent()).toContain("19");
      await retry(page).click();
      await article(page, "A-8097").waitFor();
      await button(page, "Eva Brandt").waitFor();
      expect(await head.count()).toBe(1);
      expect(await head.textContent()).toContain("19");
      expect(await retry(page).count()).toBe(0);
    }),
  10000,
);

for (const form of ["table", "tiles", "phone"])
  test(`table group handoff: retry skips the continuation of a closed group in the ${form}`, () =>
    example(
      "pageError",
      async (page) => {
        const anton = button(page, "Anton Keller");
        await retry(page).waitFor();
        if (form === "tiles") await button(page, "Kacheln").click();
        await anton.press("Enter");
        await retry(page).press("Enter");
        const first = article(page, "A-8248");
        await first.waitFor();
        await settled(page);
        expect(await anton.getAttribute("aria-expanded")).toBe("false");
        expect(await article(page, "A-8097").count()).toBe(0);
        expect(await first.evaluate((link) => link.closest("tr, .k2-tile, .k2-row")!.contains(document.activeElement))).toBe(true);
      },
      form === "phone" ? 390 : 1440,
    ));

test(
  "initial retry loads articles, the quick view and the link lead to different destinations",
  () =>
    example("initialError", async (page) => {
      await retry(page).click();
      await article(page, "A-8248").hover();
      await button(page, "Schnellansicht A-8248").click();
      await page.getByRole("dialog", { name: /Schnellansicht/ }).waitFor();
      expect(new URL(page.url()).hash).toBe("");
      await page.getByRole("link", { name: "Zum Artikel" }).click();
      await page.getByRole("dialog", { name: /Artikelseite/ }).waitFor();
      await page.waitForURL((url) => url.hash === "#/artikel/A-8248");
      await page.goBack();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await article(page, "A-8248").click();
      await button(page, "Zurück zu Artikeln").click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
    }),
  10000,
);

test("tile keyboard focus moves from selection to quick view and then to the article link", () =>
  example("tiles", async (page) => {
    const tile = page.getByRole("listitem").filter({ has: article(page, "A-8248") });
    const box = tile.getByRole("checkbox");
    const quick = button(page, "Schnellansicht A-8248");
    const preview = page.getByRole("dialog", { name: /Schnellansicht/ });
    await box.press("Tab");
    expect(await quick.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
    await page.keyboard.press("Enter");
    await preview.getByRole("img", { name: "Kommode mit Intarsien" }).waitFor();
    expect(new URL(page.url()).hash).toBe("");
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    expect(await box.isChecked()).toBe(false);
    expect(await quick.evaluate((element) => element === document.activeElement)).toBe(true);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await page.getByRole("dialog", { name: /Artikelseite/ }).waitFor();
    await page.waitForURL((url) => url.hash === "#/artikel/A-8248");
  }));

for (const width of [1440, 390, 320]) {
  test(`tile picture, quick view and checkbox have separate targets at ${width} px`, () =>
    example(
      "tiles",
      async (page) => {
        expect(await describeV2Page(page, "#root")).not.toContain("Problems");
        expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
        const tile = page.getByRole("listitem").filter({ has: article(page, "A-8248") });
        const box = tile.getByRole("checkbox");
        const quick = tile.getByRole("button", { name: "Schnellansicht A-8248" });
        const picture = (await tile.locator('[data-k2-part="Mark"]').boundingBox())!;
        const info = (await quick.boundingBox())!;
        expect(info.width).toBe(32);
        expect(info.height).toBe(32);
        expect(info.x + info.width).toBeCloseTo(picture.x + picture.width - 7);
        expect(info.y).toBeCloseTo(picture.y + 7);
        const press = width < 1024 ? "tap" : "click";
        await box[press]();
        await page.getByText("1 ausgewählt", { exact: true }).waitFor();
        expect(await page.getByRole("dialog").count()).toBe(0);
        // On touch, even the edge of the 44 px target outside the visible circle belongs to the shortcut.
        if (press === "tap") await page.touchscreen.tap(info.x - 4, info.y + info.height / 2);
        else await quick.click();
        const preview = page.getByRole("dialog", { name: /Schnellansicht/ });
        await preview.getByText("A-8248", { exact: true }).waitFor();
        expect(new URL(page.url()).hash).toBe("");
        await preview.getByRole("button", { name: "Schließen" })[press]();
        // The title of the closing preview may change before its backdrop releases the picture.
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        expect(await box.isChecked()).toBe(true);
        const center = { x: picture.x + picture.width / 2, y: picture.y + picture.height / 2 };
        if (press === "tap") await page.touchscreen.tap(center.x, center.y);
        else await page.mouse.click(center.x, center.y);
        await page.getByRole("dialog", { name: /Artikelseite/ }).waitFor();
        await page.waitForURL((url) => url.hash === "#/artikel/A-8248");
        await page.goBack();
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        expect(await box.isChecked()).toBe(true);
      },
      width,
    ));
}

for (const width of [390, 320]) {
  test(`phone keeps the picture, selection and quick view separate at ${width} px`, () =>
    example(
      "",
      async (page) => {
        const row = page.getByRole("listitem").filter({ has: article(page, "A-8248") });
        const check = row.getByRole("checkbox");
        const info = row.getByRole("button", { name: "Schnellansicht A-8248" });
        const picture = row.locator('[data-k2-part="Mark"]');
        await info.waitFor({ state: "visible" });
        expect(await picture.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
        const box = (await check.boundingBox())!;
        const mark = (await picture.boundingBox())!;
        const action = (await info.boundingBox())!;
        const price = (await row.locator(".k2-row-marks").boundingBox())!;
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.x + box.width).toBeLessThanOrEqual(mark.x);
        expect(price.x + price.width).toBeLessThanOrEqual(action.x);
        expect((await row.boundingBox())?.height).toBe(56);
        expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
        await check.tap();
        await page.getByText("1 ausgewählt", { exact: true }).waitFor();
        expect(await page.getByRole("dialog").count()).toBe(0);
        await info.tap();
        await page.getByRole("dialog", { name: /Schnellansicht/ }).waitFor();
        expect(new URL(page.url()).hash).toBe("");
        await button(page, "Schließen").tap();
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        expect(await check.isChecked()).toBe(true);
        const current = (await picture.boundingBox())!;
        await page.touchscreen.tap(current.x + current.width / 2, current.y + current.height / 2);
        await page.getByRole("dialog", { name: /Artikelseite/ }).waitFor();
        await page.waitForURL((url) => url.hash === "#/artikel/A-8248");
        await page.goBack();
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        expect(await check.isChecked()).toBe(true);
      },
      width,
    ));
}

test(
  "read-only phone users can open an article in both views without selection",
  () =>
    example(
      "readOnly",
      async (page) => {
        expect(await page.getByRole("checkbox").count()).toBe(0);
        await article(page, "A-8248").click();
        await button(page, "Zurück zu Artikeln").click();
        await button(page, "Kacheln").click();
        await page.getByRole("list", { name: "Artikel" }).waitFor();
        expect(await page.getByRole("checkbox").count()).toBe(0);
        await button(page, "Schnellansicht A-8248").tap();
        await page.getByRole("dialog", { name: /Schnellansicht/ }).waitFor();
        await button(page, "Schließen").tap();
        await article(page, "A-8248").click();
        await page.getByRole("dialog", { name: /Artikelseite/ }).waitFor();
      },
      390,
    ),
  10000,
);

test(
  "a new search cancels a page in flight and resets the selection, a tab limits the results",
  () =>
    example("selected", async (page) => {
      await page.getByText("18 ausgewählt").waitFor();
      const search = page.getByRole("searchbox");
      await search.fill("Kamera");
      await search.fill("A-8100");
      await article(page, "A-8100").waitFor();
      expect(await page.getByRole("toolbar", { name: "Auswahl" }).count()).toBe(0);
      await search.fill("Schreibtisch");
      await button(page, "setz alle Filter zurück").click();
      await article(page, "A-8248").waitFor();
      await page.getByRole("button", { name: /Verkauft/ }).click();
      await article(page, "A-8245").waitFor();
      expect(await article(page, "A-8248").count()).toBe(0);
      expect(await page.getByRole("row").nth(1).textContent()).toContain("Verkauft");
    }),
  10000,
);

for (const width of [1440, 390])
  for (const scene of ["grouped", ""] as const)
    test(
      `switching presentation keeps the article in sight at ${width} px, grouped=${!!scene}`,
      () =>
        example(
          scene,
          async (page) => {
            const first = button(page, "Anton Keller");
            if (scene) {
              await first.click();
              await button(page, "Eva Brandt").waitFor();
            }
            await button(page, "Kacheln").click();
            if (scene) expect(await first.getAttribute("aria-expanded")).toBe("false");
            // Anchor on an article, independent of how many group headers precede its tile.
            const item = article(page, scene ? "A-8184" : "A-8240");
            const tile = page.getByRole("listitem").filter({ has: item });
            await tile.evaluate((element) => element.scrollIntoView({ block: "start" }));
            const checkArticle = async () => {
              await item.waitFor();
              await settled(page);
              expect(
                await item.evaluate((link) => {
                  const box = link.getBoundingClientRect();
                  return link.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
                }),
              ).toBe(true);
            };
            await checkArticle();
            await button(page, "Liste").click();
            await checkArticle();
            await button(page, "Kacheln").click();
            await checkArticle();
            if (scene) expect(await first.getAttribute("aria-expanded")).toBe("false");
            expect(
              await tile.evaluate((element) => {
                const box = element.getBoundingClientRect();
                return [box.top + 1, box.bottom - 1].every((y) => element.contains(document.elementFromPoint(box.left + box.width / 2, y)));
              }),
            ).toBe(true);
          },
          width,
        ),
      15000,
    );

test(
  "the grouping menu operates on the whole result and offers an ungrouped view",
  () =>
    example("selected", async (page) => {
      await button(page, "Gruppieren").click();
      await page.getByRole("menuitemradio", { name: "Einliefernde" }).click();
      await button(page, "Anton Keller").waitFor();
      await page.getByText("18 ausgewählt").waitFor();
      await button(page, "Gruppierung: Einliefernde").click();
      await page.getByRole("menuitemradio", { name: "Keine Gruppen" }).click();
      await article(page, "A-8248").waitFor();
      expect(await button(page, "Anton Keller").count()).toBe(0);
      expect(await check(page, "A-8248").isChecked()).toBe(true);
    }),
  10000,
);

test(
  "the confirmed search and view survive reload in the same example",
  () =>
    example("grouped", async (page) => {
      await page.getByRole("searchbox").fill("A-8100");
      await article(page, "A-8100").waitFor();
      await button(page, "Kacheln").click();
      await page.waitForURL((url) => url.searchParams.get("display") === "tiles");
      expect(new URL(page.url()).searchParams.get("state")).toBe("grouped");
      await page.reload();
      await mount(page);
      await page.getByRole("list", { name: "Artikel" }).waitFor();
      expect(await page.getByRole("searchbox").inputValue()).toBe("A-8100");
      const entries = page.getByRole("listitem").filter({ visible: true });
      expect(await entries.count()).toBe(2);
      expect(await entries.first().getByRole("button", { expanded: true }).count()).toBe(1);
      expect(await entries.last().getByRole("link").count()).toBe(1);
      await article(page, "A-8100").waitFor();
    }),
  10000,
);

test(
  "the status filter changes the scope and removal recovers the full result",
  () =>
    example("selected", async (page) => {
      await button(page, "Filter").click();
      await page.getByRole("menuitem", { name: /Stand/ }).click();
      await page.getByRole("option", { name: "Verkauft" }).click();
      await page.keyboard.press("Escape");
      await page.waitForURL((url) => url.searchParams.get("status") === "sold");
      expect(await page.getByRole("toolbar", { name: "Auswahl" }).count()).toBe(0);
      expect(await page.getByRole("row").nth(1).textContent()).toContain("Verkauft");
      await button(page, "Filter Stand entfernen").click();
      await article(page, "A-8248").waitFor();
      expect(new URL(page.url()).searchParams.has("status")).toBe(false);
    }),
  10000,
);

test(
  "tile paging keeps the failed page available and appends the remaining member of the group",
  () =>
    example("pageError", async (page) => {
      await retry(page).waitFor();
      await button(page, "Kacheln").click();
      await retry(page).click();
      await article(page, "A-8097").waitFor();
      expect(await button(page, "Anton Keller").count()).toBe(1);
      expect(await retry(page).count()).toBe(0);
    }),
  10000,
);

test(
  "on the phone tap chooses a return independently of the link and the group toggle",
  () =>
    example(
      "returns",
      async (page) => {
        await page.getByRole("checkbox").first().tap();
        await page.getByText("1 ausgewählt", { exact: true }).waitFor();
        await button(page, "Kacheln").tap();
        expect(await page.getByRole("checkbox").first().isChecked()).toBe(true);
        await page.getByRole("link", { name: "Anton Keller" }).tap();
        const dialog = page.getByRole("dialog", { name: "Retouren an Anton Keller" });
        await dialog.waitFor();
        await button(page, "Zurück zu allen Retouren").tap();
        await dialog.waitFor({ state: "hidden" });
        expect(await page.getByRole("checkbox").first().isChecked()).toBe(true);
        expect(await button(page, "Anton Keller").getAttribute("aria-expanded")).toBe("true");
      },
      390,
    ),
  10000,
);
