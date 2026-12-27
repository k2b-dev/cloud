import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import type { states } from "../../skills/k2b-ui/recipes/filtered-table";
import { launchBrowser, launchHookMs, pageErrors, settled, storedCookie } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import { LIST_QUERY_MAX_LENGTH } from "./list-query";
import { describeV2Page, measureV2Layout } from "./testing";

const css = await Bun.file(join(import.meta.dir, "v2.css")).text();
const root = mkdtempSync(join(tmpdir(), "filtered-table-"));
let browser: Browser;
let bundle: string;
let render: typeof import("../../test/v2-filtered-table.server").render;

beforeAll(async () => {
  const file = join(root, "render.js");
  await Bun.write(file, await bundleV2Entry("v2-filtered-table.server.tsx", "ssr"));
  ({ render } = await import(file));
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-filtered-table.client.tsx", "dom")]);
}, launchHookMs);

afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

const links = (page: Page) => page.locator('a[href^="#/orders/"]:visible');
const ids = (page: Page) => links(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href")?.split("/").pop()));
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const select = (page: Page, name: string) => page.getByRole("checkbox", { name, exact: true });
// The headings are links to the order they lead to.
const sortBy = (page: Page, name: RegExp) => page.getByRole("columnheader", { name }).getByRole("link");
const heads = (page: Page) => page.getByRole("columnheader").allTextContents();

async function example(scene: keyof typeof states | "", exercise: (page: Page) => Promise<void>, width = 1440) {
  const page = await browser.newPage({ viewport: { width, height: 720 }, hasTouch: width < 1024, reducedMotion: "reduce" });
  page.setDefaultTimeout(2500);
  const errors = pageErrors(page);
  try {
    const server = render(scene);
    await page.route("https://example.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en-GB" data-theme="${width < 1024 ? "dark" : "light"}"><head><meta charset="utf-8">${server.script}<style>${css}
        html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }
        .ti { display: inline-block; width: 1em; height: 1em; }
        </style></head><body class="k2-ui"><div id="root" data-scene="${scene}">${server.html}</div></body></html>`,
      }),
    );
    await page.goto("https://example.test/orders");
    const visible = async () => ({
      ids: await ids(page),
      heads: await heads(page),
      search: await page.getByRole("searchbox").inputValue(),
    });
    const first = await visible();
    await page.addScriptTag({ content: bundle });
    expect(errors).toEqual([]);
    await page.locator("#root[data-hydrated]").waitFor();
    await settled(page);
    expect(await visible()).toEqual(first);
    expect(await describeV2Page(page, "#root")).not.toContain("Problems");
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    await exercise(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}

test(
  "tabs, status, amount, search and reset operate on the complete order set",
  () =>
    example("", async (page) => {
      expect(await ids(page)).toEqual(["A-1042", "A-1047", "A-1051"]);
      // Only the open view says how many orders it holds.
      await button(page, "All orders 3 of 34").waitFor();
      await button(page, "This week").click();
      expect(await ids(page)).toEqual(["A-1047", "A-1051"]);
      await button(page, "This week 2 of 5").waitFor();
      await button(page, "All orders").click();
      await button(page, "Edit filter Status is Open or In progress").click();
      await page.getByRole("option", { name: "In progress" }).click();
      await page.keyboard.press("Escape");
      expect(await ids(page)).toEqual(["A-1042", "A-1051"]);
      await button(page, "Edit filter Amount from 500 €").click();
      const upper = page.getByLabel(/^To/);
      await upper.fill("760");
      await upper.press("Enter");
      await page.keyboard.press("Escape");
      expect(await ids(page)).toEqual(["A-1051"]);
      await button(page, "Remove filter Amount").click();
      expect(await links(page).count()).toBe(9);
      await button(page, "Reset").click();
      expect(new Set(await ids(page)).size).toBe(34);
      const search = page.getByRole("searchbox");
      await search.fill("winter");
      expect(await links(page).count()).toBe(5);
      await search.fill("A-1175");
      expect(await ids(page)).toEqual(["A-1175"]);
      await search.fill("x".repeat(LIST_QUERY_MAX_LENGTH + 1));
      expect(await search.inputValue()).toBe("A-1175");
      await search.fill("Stainless steel");
      await page.getByText("No results for “Stainless steel”.").waitFor();
      await button(page, "Clear search").click();
      expect(await links(page).count()).toBe(34);
      expect(await search.evaluate((node) => node === document.activeElement)).toBe(true);
    }),
  15000,
);

test(
  "grouping, sorting and both ways back from details preserve selection and folded groups",
  () =>
    example("", async (page) => {
      const picked = select(page, "Select Oak kitchen fronts A-1047");
      await picked.press("Space");
      await button(page, "Group by").click();
      await page.getByRole("menuitemradio", { name: "Status" }).click();
      const fold = button(page, "Open");
      expect(await page.getByRole("row").filter({ has: fold }).textContent()).toContain("2");
      await fold.press("Enter");
      await sortBy(page, /Amount/).click();
      expect(await page.locator('th[aria-sort="descending"]').textContent()).toBe("Amount");
      expect(await ids(page)).toEqual(["A-1047"]);
      await links(page).first().click();
      // The order opens in a pane beside the list, which stays mounted.
      const detail = page.getByRole("region", { name: "Oak kitchen fronts" });
      await detail.getByText("Winter Architects").waitFor();
      await detail.getByRole("link", { name: "Close", exact: true }).click();
      await detail.waitFor({ state: "hidden" });
      await links(page).first().press("Enter");
      await detail.waitFor();
      await page.goBack();
      await detail.waitFor({ state: "hidden" });
      expect(await fold.getAttribute("aria-expanded")).toBe("false");
      expect(await picked.isChecked()).toBe(true);
      await button(page, "Group: Status").click();
      await page.getByRole("menuitemradio", { name: "No groups" }).click();
      expect(await ids(page)).toEqual(["A-1047", "A-1042", "A-1051"]);
      await select(page, "Select all orders").check();
      await button(page, "Show total").click();
      const summary = page.getByRole("dialog", { name: "Selection" });
      await summary.getByText("€5,460").waitFor();
      await summary.getByRole("button", { name: "Close" }).click();
      await summary.waitFor({ state: "hidden" });
      await page.getByRole("searchbox").fill("shelving");
      expect(await select(page, "Select Archive shelving A-1051").isChecked()).toBe(false);
    }),
  15000,
);

test("sorting the loaded orders in place keeps focus and skips the loading state", () =>
  example("", async (page) => {
    const sort = sortBy(page, /Amount/);
    const first = await links(page).first().elementHandle();
    await sort.press("Enter");
    expect(await ids(page)).toEqual(["A-1047", "A-1042", "A-1051"]);
    expect(await first!.evaluate((node) => node.isConnected)).toBe(true);
    expect(await sort.evaluate((node) => node === document.activeElement)).toBe(true);
    expect(await page.locator('th[aria-sort="descending"]').textContent()).toBe("Amount");
    expect(await page.locator('table [aria-busy="true"], tr[data-loading]').count()).toBe(0);
  }));

test("hiding a sorted column exposes a way back, reset restores all columns", () =>
  example(
    "threeColumns",
    async (page) => {
      expect(await heads(page)).toEqual(["", "Order", "Due", "Amount"]);
      expect(await ids(page)).toEqual(["A-1051", "A-1047", "A-1042"]);
      await button(page, "Columns").click();
      await select(page, "Due").uncheck();
      await button(page, "Done").click();
      expect(await heads(page)).toEqual(["", "Order", "Amount"]);
      await button(page, "Show sorted column Due").click();
      expect(await page.locator('th[aria-sort="descending"]').textContent()).toBe("Due");
      await button(page, "Columns").click();
      await button(page, "Restore defaults").click();
      expect(await heads(page)).toEqual(["", "Order", "Customer", "Status", "Due", "Amount"]);
      expect(await storedCookie(page, "k2_table_layouts")).toBeUndefined();
    },
    820,
  ));

test(
  "phone order menu and tablet headers share the sort and selection",
  () =>
    example(
      "",
      async (page) => {
        expect(await heads(page)).toEqual([]);
        await page.getByRole("checkbox").first().tap();
        await page.getByRole("button", { name: /Sort/ }).tap();
        await page.getByRole("menuitemradio", { name: "Amount ↓" }).tap();
        expect(await ids(page)).toEqual(["A-1047", "A-1042", "A-1051"]);
        await page.setViewportSize({ width: 700, height: 720 });
        await settled(page);
        expect(await heads(page)).toEqual(["", "Order", "Customer", "Status", "Amount"]);
        expect(await page.locator('th[aria-sort="descending"]').textContent()).toBe("Amount");
        expect(await select(page, "Select Hallway cupboard A-1042").isChecked()).toBe(true);
        await button(page, "Columns").tap();
        await select(page, "Due").check();
        await button(page, "Done").tap();
        expect(await heads(page)).toContain("Due");
      },
      390,
    ),
  15000,
);

test("a real empty search can recover", () =>
  example(
    "empty",
    async (page) => {
      expect(await page.getByRole("searchbox").inputValue()).toBe("Steel");
      await button(page, "clear the search").click();
      expect(await links(page).count()).toBe(34);
    },
    390,
  ));

test("loading exposes neither stale counts nor actionable rows", () =>
  example("loading", async (page) => {
    expect(await links(page).count()).toBe(0);
    expect(await page.getByRole("navigation", { name: "Views" }).getByRole("button").allTextContents()).toEqual([
      "All orders",
      "This week",
    ]);
    expect(await page.locator('[aria-busy="true"]').count()).toBeGreaterThan(0);
  }));

test(
  "the grouped fixture starts with all orders and groups the lookup result by customer",
  () =>
    example("grouped", async (page) => {
      expect(await links(page).count()).toBe(34);
      const group = (name: string) => page.getByRole("row").filter({ has: button(page, name) });
      expect(await group("Done").textContent()).toContain("20");
      await button(page, "Group: Status").click();
      await page.getByRole("menuitemradio", { name: "Customer" }).click();
      expect(await group("Oswald family").textContent()).toContain("4");
      await button(page, "Filter").click();
      await page.getByRole("menuitem", { name: "Customer" }).click();
      await page.getByRole("searchbox", { name: "Search Customer" }).fill("Oswald");
      await page.getByRole("option", { name: "Oswald family" }).click();
      await page.keyboard.press("Escape");
      expect(await ids(page)).toEqual(["A-1042", "A-1075", "A-1163", "A-1103"]);
      await button(page, "Remove filter Customer").click();
      expect(await links(page).count()).toBe(34);
    }),
  15000,
);

test("a pending tile sets the same status filter as the editor, stays while it is set and takes it away", () =>
  example("pending", async (page) => {
    const tile = page.getByRole("button", { name: /Confirm delivery dates/ });
    await tile.click();
    expect(await ids(page)).toEqual(["A-1042", "A-1051"]);
    await button(page, "Edit filter Status is Open").waitFor({ state: "visible" });
    expect(await tile.getAttribute("aria-pressed")).toBe("true");
    expect(await page.getByText("Check production").count()).toBe(1);
    await tile.click();
    await button(page, "Edit filter Status is Open").waitFor({ state: "detached" });
    expect(await tile.getAttribute("aria-pressed")).toBe("false");
  }));
