import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type axeCore from "axe-core";
import type { Browser, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import type { states } from "../../skills/k2b-ui/recipes/article-table";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle } from "../../test/v2-behavior/harness";
import { describeV2Page, measureV2Layout } from "./testing";

const css = shippedV2Sheet(resolve(import.meta.dir, "../.."));
declare global {
  interface Window {
    axe?: typeof axeCore;
    __furtherPages?: (() => void)[];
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
        body: `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><style>${css}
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
              ? ["Items", "Status", "Actions"]
              : ["Items", "Consignor", "Consignment", "Location", "Status", "Ends", "Price", "Actions"],
        );
        const head = page.locator('[data-slot="head"] > [data-k2-part="Bar"]');
        const tabs = head.getByRole("navigation", { name: "Status" });
        // The views stand alone: no title repeats what the place is called.
        expect(await head.getByText("Items", { exact: true }).count()).toBe(0);
        const tabBox = await tabs.boundingBox();
        if (!tabBox) throw new Error("Missing article views");
        expect(tabBox.x).toBeLessThanOrEqual(24);
        if (width < 600) {
          expect(tabBox.height).toBeGreaterThanOrEqual(44);
          // On the phone the filter sheet holds the order.
          expect(await head.getByRole("button", { name: /Sort/ }).count()).toBe(0);
        }
        // Only the open view says how many items it holds.
        await tabs.getByRole("button", { name: /All.*156/ }).waitFor();
        if (width >= 390) await tabs.getByRole("button", { name: "Sold", exact: true }).waitFor();
        if (width === 700) await head.getByRole("button", { name: "Columns", exact: true }).waitFor();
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
        const views = head.getByRole("group", { name: "View" });
        const list = views.getByRole("button", { name: "List" });
        const tiles = views.getByRole("button", { name: "Tiles" });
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
      const columns = page.getByRole("button", { name: "Columns", exact: true });
      await columns.tap();
      await page.getByRole("checkbox", { name: "Location", exact: true }).check();
      await button(page, "Done").tap();
      const place = page.getByRole("columnheader", { name: /Location/ });
      await place.waitFor();
      await page.setViewportSize({ width: 820, height: 720 });
      await settled(page);
      await columns.tap();
      await page.getByRole("checkbox", { name: "Location", exact: true }).uncheck();
      await button(page, "Done").tap();
      await place.waitFor({ state: "hidden" });
      await page.setViewportSize({ width: 700, height: 720 });
      await settled(page);
      await columns.tap();
      expect(await page.getByRole("checkbox", { name: "Location", exact: true }).isChecked()).toBe(false);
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
    expect(await page.getByRole("columnheader", { name: "Actions", exact: true }).count()).toBe(1);
  }));

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const check = (page: Page, id: string) => page.getByRole("checkbox", { name: new RegExp(id) });
const article = (page: Page, id: string) => page.locator(`a[href$="/items/${id}"]:visible`);
const retry = (page: Page) => page.getByRole("button", { name: /^(Retry|Try again)$/ });
// An open article or the returns of one person stand in a pane beside the list; on the phone the pane is the page.
const detail = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const close = (page: Page, name: string) => detail(page, name).getByRole("link", { name: "Close", exact: true });
const back = (page: Page, name: string) => page.getByRole("link", { name, exact: true });
const chest = "Inlaid chest of drawers";

// The two texts stand beside each other in the wide table, and under each other in the narrower one.
for (const [width, height] of [
  [1440, 44],
  [1200, 52],
] as const)
  for (const scene of ["grouped", "readOnly"] as const) {
    test(`articles with two texts keep the virtual row height at ${width} px with and without selection: ${scene}`, () =>
      example(
        scene,
        async (page) => {
          const rows = page.locator("tbody > tr[data-virtual-index]").filter({ has: page.locator('a[href*="/items/"]') });
          await rows.first().waitFor();
          expect((await rows.getByRole("checkbox").count()) > 0).toBe(scene === "grouped");
          const heights = await rows.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().height));
          expect([...new Set(heights)]).toEqual([height]);
        },
        width,
      ));
  }

test("the article table keeps its focus, rows and address until the latest sort has arrived", () =>
  example("", async (page) => {
    const table = page.getByRole("table", { name: "Items" });
    const rows = () => table.locator('tbody a[href^="#/items/"]').evaluateAll((links) => links.map((link) => link.getAttribute("href")));
    const header = (name: string) => table.getByRole("link", { name, exact: true });
    const before = await rows();
    expect(before.length).toBeGreaterThan(1);
    const url = page.url();
    const original = await table.locator("th[aria-sort]").textContent();
    const scroll = page.locator(".k2-pane > .k2-scroll:has(.k2-table-scroll)");
    await scroll.evaluate((node) => node.scrollTo(0, 120));
    // the scroll brings further rows into the window, a frame later
    await table.locator('tbody a[href^="#/items/"]').nth(before.length).waitFor({ state: "attached" });
    await settled(page);
    const visible = await rows();
    const held = await table.locator("tbody tr[data-virtual-index]").first().elementHandle();
    await page.clock.install({ time: new Date("2026-03-02T09:00:00Z") });
    await page.clock.pauseAt(new Date("2026-03-02T09:01:00Z"));
    await header("Price").press("Enter");
    expect(await held!.evaluate((row) => row.isConnected)).toBe(true);
    expect(await rows()).toEqual(visible);
    expect(await table.locator("th[aria-sort]").textContent()).toBe(original);
    expect(await header("Price").getAttribute("aria-busy")).toBe("true");
    await page.clock.runFor(60);
    await header("Consignment").press("Enter");
    await page.clock.runFor(60);
    await page.keyboard.press("Enter");
    await page.clock.runFor(80);
    expect(page.url()).toBe(url);
    expect(await rows()).toEqual(visible);
    expect(await scroll.evaluate((node) => node.scrollTop)).toBe(120);
    expect(await table.locator("th[aria-sort]").textContent()).toBe(original);
    expect(await header("Consignment").evaluate((node) => node === document.activeElement)).toBe(true);
    expect(await table.locator("[data-sorting], tr[data-loading]").count()).toBe(0);
    await page.clock.runFor(30);
    await page.clock.resume();
    await page.waitForURL((url) => url.searchParams.get("sort") === "consignment.desc");
    await settled(page);
    expect(await table.locator('th[aria-sort="descending"]').textContent()).toBe("Consignment");
    expect(await rows()).not.toEqual(visible);
    expect(await header("Consignment").evaluate((node) => node === document.activeElement)).toBe(true);
    expect(await table.locator('thead [aria-busy="true"]').count()).toBe(0);
  }));

test("a sort that interrupts paging holds the visible end of the last loaded page", () =>
  example("", async (page) => {
    const scroll = page.locator(".k2-pane > .k2-scroll:has(.k2-table-scroll)");
    await page.clock.install({ time: new Date("2026-03-02T09:00:00Z") });
    await page.clock.pauseAt(new Date("2026-03-02T09:01:00Z"));
    await scroll.evaluate((node) => node.scrollTo(0, node.scrollHeight));
    await page.clock.runFor(64);
    const offset = await scroll.evaluate((node) => node.scrollTop);
    expect(offset).toBeGreaterThan(200);
    await page.getByRole("columnheader", { name: /Price/ }).getByRole("link").press("Enter");
    await page.clock.runFor(64);
    expect(await scroll.evaluate((node) => node.scrollTop)).toBe(offset);
    await page.clock.runFor(450);
    await page.clock.resume();
    await page.waitForURL((url) => url.searchParams.get("sort") === "amount.desc");
    expect(await page.locator("th[aria-sort]").textContent()).toBe("Price");
  }));

test("a failed article sort keeps the confirmed page available for a retry", () =>
  example("sortError", async (page) => {
    const table = page.getByRole("table", { name: "Items" });
    const sort = table.getByRole("link", { name: "Price", exact: true });
    const first = table.locator('a[href^="#/items/"]').first();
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
    expect(await table.locator("th[aria-sort]").textContent()).toBe("Ends");
    expect(page.url()).toBe(url);
    await retry(page).press("Enter");
    await page.waitForURL((url) => url.searchParams.get("sort") === "amount.desc");
    expect(await table.locator("th[aria-sort]").textContent()).toBe("Price");
    expect(await first.getAttribute("href")).not.toBe(original);
    expect(await retry(page).count()).toBe(0);
  }));

test("a new article search removes the previous rows immediately and supersedes the sort", () =>
  example("", async (page) => {
    const table = page.getByRole("table", { name: "Items" });
    await page.clock.install({ time: new Date("2026-03-02T09:00:00Z") });
    await page.clock.pauseAt(new Date("2026-03-02T09:01:00Z"));
    await table.getByRole("link", { name: "Price", exact: true }).press("Enter");
    await page.clock.runFor(50);
    await page.getByRole("searchbox").fill("A-8248");
    expect(await page.locator('a[href^="#/items/"]').count()).toBe(0);
    await page.clock.runFor(60);
    expect(await page.locator('a[href^="#/items/"]').count()).toBe(0);
    await page.clock.runFor(60);
    await page.clock.resume();
    await article(page, "A-8248").waitFor();
    expect(await table.locator('a[href^="#/items/"]').count()).toBe(1);
    expect(new URL(page.url()).searchParams.get("q")).toBe("A-8248");
  }));

test(
  "loaded selection, all results and one exception survive new pages, sorting and the switch to tiles",
  () =>
    example("", async (page) => {
      await page.getByRole("checkbox", { name: "Select all loaded items" }).click();
      await button(page, "Select all 156").click();
      await page.getByText("All 156 selected").waitFor();
      await check(page, "A-8248").uncheck();
      await page.getByText("155 selected").waitFor();
      await page.getByRole("columnheader", { name: /Price/ }).getByRole("link").click();
      await page.locator('th[aria-sort="descending"]').filter({ hasText: "Price" }).waitFor();
      await button(page, "Tiles").click();
      await page.getByRole("list", { name: "Items" }).waitFor();
      expect(await page.getByRole("checkbox").first().isChecked()).toBe(true);
      await button(page, "Change location").click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("Gallery").click();
      await dialog.getByRole("button", { name: "Change location" }).click();
      await page.getByText(/Location of 155 items/).waitFor();
      await button(page, "List").click();
      const search = page.getByRole("searchbox");
      await search.fill("A-8248");
      await article(page, "A-8248").waitFor();
      expect(await page.getByRole("cell", { name: "Hall 1" }).count()).toBe(1);
      await search.fill("A-8100");
      await article(page, "A-8100").waitFor();
      expect(await page.getByRole("cell", { name: "Gallery" }).count()).toBe(1);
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
      await button(page, "Tiles").click();
      expect(await toggle.getAttribute("aria-expanded")).toBe("false");
      await page.getByRole("checkbox").first().press("Space");
      await page.getByText("1 selected", { exact: true }).waitFor();
      await checkRoles(page);
      await link.press("Enter");
      const returns = "Returns to Anton Keller";
      await detail(page, returns).getByRole("table").waitFor();
      await close(page, returns).click();
      await detail(page, returns).waitFor({ state: "hidden" });
      expect(await toggle.getAttribute("aria-expanded")).toBe("false");
      expect(await page.getByRole("checkbox").first().isChecked()).toBe(true);
      await toggle.press("Space");
      await button(page, "List").click();
      expect(await toggle.getAttribute("aria-expanded")).toBe("true");
    }),
  15000,
);

/**
 * Keeps the recipe's further pages back until the test lets one go: it answers a request for one after 420 ms, and
 * with this the test says when. To be called before the page mounts.
 */
const holdFurtherPages = () => {
  const answers: (() => void)[] = [];
  const timeout = window.setTimeout.bind(window);
  window.setTimeout = Object.assign((handler: TimerHandler, delay?: number) => {
    if (delay !== 420 || typeof handler !== "function") return timeout(handler, delay);
    answers.push(() => handler());
    return 0;
  }, window.setTimeout);
  window.__furtherPages = answers;
};

const orFail = (wait: Promise<unknown>, missing: string) =>
  wait.catch((cause) => {
    throw new Error(missing, { cause });
  });

for (const form of ["table", "tiles", "phone"])
  test(
    `the link of a group head keeps the keyboard focus when the next page arrives, in the ${form}`,
    () =>
      example(
        "returns",
        async (page) => {
          await page.addInitScript(holdFurtherPages);
          await page.reload();
          await mount(page);
          const link = page.getByRole("link", { name: "Anton Keller" });
          // Folding his group leaves nothing but its head in view, so the list asks for the next page.
          await button(page, "Anton Keller").press("Enter");
          if (form === "tiles") await button(page, "Tiles").click();
          await link.focus();
          const held = await link.elementHandle();
          await orFail(
            page.waitForFunction(() => window.__furtherPages?.length),
            "The list asked for no further page",
          );
          await page.evaluate(() => window.__furtherPages!.shift()!());
          // The head is drawn anew while its link has the focus. Without that this would prove nothing.
          await orFail(
            page.waitForFunction((node) => !node!.isConnected, held),
            "The page arrived and the head kept its link",
          );
          expect(await link.evaluate((node) => node === document.activeElement)).toBe(true);
          await page.keyboard.press("Enter");
          await detail(page, "Returns to Anton Keller").waitFor();
        },
        form === "phone" ? 390 : 1440,
      ),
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
        if (form === "tiles") await button(page, "Tiles").click();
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
      await button(page, "Retry").click();
      await article(page, "A-8248").hover();
      await button(page, "Quick view A-8248").click();
      await page.getByRole("dialog", { name: /Quick view/ }).waitFor();
      expect(new URL(page.url()).hash).toBe("");
      await page.getByRole("dialog").getByRole("link", { name: chest }).click();
      await detail(page, chest).waitFor();
      await page.waitForURL((url) => url.hash === "#/items/A-8248");
      expect(await page.getByRole("dialog").count()).toBe(0);
      await page.goBack();
      await detail(page, chest).waitFor({ state: "hidden" });
      await article(page, "A-8248").click();
      await close(page, chest).click();
      await detail(page, chest).waitFor({ state: "hidden" });
    }),
  10000,
);

test("tile keyboard focus moves from selection to quick view and then to the article link", () =>
  example("tiles", async (page) => {
    const tile = page.getByRole("listitem").filter({ has: article(page, "A-8248") });
    const box = tile.getByRole("checkbox");
    const quick = button(page, "Quick view A-8248");
    const preview = page.getByRole("dialog", { name: /Quick view/ });
    await box.press("Tab");
    expect(await quick.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
    await page.keyboard.press("Enter");
    await preview.getByRole("img", { name: "Inlaid chest of drawers" }).waitFor();
    expect(new URL(page.url()).hash).toBe("");
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    expect(await box.isChecked()).toBe(false);
    expect(await quick.evaluate((element) => element === document.activeElement)).toBe(true);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await detail(page, chest).waitFor();
    await page.waitForURL((url) => url.hash === "#/items/A-8248");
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
        const quick = tile.getByRole("button", { name: "Quick view A-8248" });
        const picture = (await tile.locator('[data-k2-part="Mark"]').boundingBox())!;
        const info = (await quick.boundingBox())!;
        expect(info.width).toBe(32);
        expect(info.height).toBe(32);
        expect(info.x + info.width).toBeCloseTo(picture.x + picture.width - 7);
        expect(info.y).toBeCloseTo(picture.y + 7);
        const press = width < 1024 ? "tap" : "click";
        await box[press]();
        await page.getByText("1 selected", { exact: true }).waitFor();
        expect(await page.getByRole("dialog").count()).toBe(0);
        // On touch, even the edge of the 44 px target outside the visible circle belongs to the shortcut.
        if (press === "tap") await page.touchscreen.tap(info.x - 4, info.y + info.height / 2);
        else await quick.click();
        const preview = page.getByRole("dialog", { name: /Quick view/ });
        await preview.getByRole("link", { name: chest }).waitFor();
        expect(new URL(page.url()).hash).toBe("");
        await preview.getByRole("button", { name: "Close" })[press]();
        // The title of the closing preview may change before its backdrop releases the picture.
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        expect(await box.isChecked()).toBe(true);
        const center = { x: picture.x + picture.width / 2, y: picture.y + picture.height / 2 };
        if (press === "tap") await page.touchscreen.tap(center.x, center.y);
        else await page.mouse.click(center.x, center.y);
        await detail(page, chest).waitFor();
        await page.waitForURL((url) => url.hash === "#/items/A-8248");
        await page.goBack();
        await detail(page, chest).waitFor({ state: "hidden" });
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
        const info = row.getByRole("button", { name: "Quick view A-8248" });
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
        await page.getByText("1 selected", { exact: true }).waitFor();
        expect(await page.getByRole("dialog").count()).toBe(0);
        await info.tap();
        await page.getByRole("dialog", { name: /Quick view/ }).waitFor();
        expect(new URL(page.url()).hash).toBe("");
        await button(page, "Close").tap();
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        expect(await check.isChecked()).toBe(true);
        const current = (await picture.boundingBox())!;
        await page.touchscreen.tap(current.x + current.width / 2, current.y + current.height / 2);
        await detail(page, chest).waitFor();
        await page.waitForURL((url) => url.hash === "#/items/A-8248");
        await page.goBack();
        await detail(page, chest).waitFor({ state: "hidden" });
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
        await back(page, "Items").click();
        await button(page, "Tiles").click();
        await page.getByRole("list", { name: "Items" }).waitFor();
        expect(await page.getByRole("checkbox").count()).toBe(0);
        await button(page, "Quick view A-8248").tap();
        await page.getByRole("dialog", { name: /Quick view/ }).waitFor();
        await button(page, "Close").tap();
        await article(page, "A-8248").click();
        await detail(page, chest).waitFor();
      },
      390,
    ),
  10000,
);

test(
  "a new search cancels a page in flight and resets the selection, a tab limits the results",
  () =>
    example("selected", async (page) => {
      await page.getByText("18 selected").waitFor();
      const search = page.getByRole("searchbox");
      await search.fill("Camera");
      await search.fill("A-8100");
      await article(page, "A-8100").waitFor();
      expect(await page.getByRole("toolbar", { name: "Selection" }).count()).toBe(0);
      await search.fill("Desk");
      await button(page, "clear the search").click();
      await article(page, "A-8248").waitFor();
      await page.getByRole("button", { name: /Sold/ }).click();
      await article(page, "A-8245").waitFor();
      expect(await article(page, "A-8248").count()).toBe(0);
      expect(await page.getByRole("row").nth(1).textContent()).toContain("Sold");
    }),
  10000,
);

// A phone list that mounts inside a stacked split starts at its top, not at `initialKey`: the virtual list then takes the
// document as its scroller. Add 390 px here once it takes the split.
for (const width of [1440])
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
            await button(page, "Tiles").click();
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
            await button(page, "List").click();
            await checkArticle();
            await button(page, "Tiles").click();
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
      await button(page, "Group by").click();
      await page.getByRole("menuitemradio", { name: "Consignor" }).click();
      await button(page, "Anton Keller").waitFor();
      await page.getByText("18 selected").waitFor();
      await button(page, "Group: Consignor").click();
      await page.getByRole("menuitemradio", { name: "No groups" }).click();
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
      await button(page, "Tiles").click();
      await page.waitForURL((url) => url.searchParams.get("display") === "tiles");
      expect(new URL(page.url()).searchParams.get("state")).toBe("grouped");
      await page.reload();
      await mount(page);
      await page.getByRole("list", { name: "Items" }).waitFor();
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
      await page.getByRole("menuitem", { name: /^Status/ }).click();
      await page.getByRole("option", { name: "Sold" }).click();
      await page.keyboard.press("Escape");
      await page.waitForURL((url) => url.searchParams.get("status") === "sold");
      expect(await page.getByRole("toolbar", { name: "Selection" }).count()).toBe(0);
      expect(await page.getByRole("row").nth(1).textContent()).toContain("Sold");
      await button(page, "Remove filter Status").click();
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
      await button(page, "Tiles").click();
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
        await page.getByText("1 selected", { exact: true }).waitFor();
        await button(page, "Tiles").tap();
        expect(await page.getByRole("checkbox").first().isChecked()).toBe(true);
        await page.getByRole("link", { name: "Anton Keller" }).tap();
        const returns = detail(page, "Returns to Anton Keller");
        await returns.waitFor();
        await back(page, "All returns").tap();
        await returns.waitFor({ state: "hidden" });
        expect(await page.getByRole("checkbox").first().isChecked()).toBe(true);
        expect(await button(page, "Anton Keller").getAttribute("aria-expanded")).toBe("true");
      },
      390,
    ),
  10000,
);
