// A cell that renders again replaces the input a person is typing in, and an input that saves on blur can save the
// half-typed value (#6890). In development `Table` and `DataTable` say so once for each column; the pattern of the
// documentation keeps the input, its text and the focus.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type { PriceList } from "../../test/table-cell-input.client";
import { bundleV2Entry } from "../../test/v2-bundle";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("table-cell-input.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => browser?.close());

/** `warnings`: everything `pageErrors` collects, which holds the table's warning, so other browser tests fail on it too. */
const withList = async (config: PriceList, run: (page: Page, warnings: string[]) => Promise<void>) => {
  const page = await browser.newPage();
  page.setDefaultTimeout(3000);
  const warnings = pageErrors(page);
  try {
    await page.setContent('<!doctype html><html lang="en"><body class="k2-ui k2b-ui"><div id="root"></div></body></html>');
    await page.evaluate((list) => {
      window.__priceList = list;
    }, config);
    await page.addScriptTag({ content: client });
    await settled(page);
    await run(page, warnings);
  } finally {
    await page.close();
  }
};

type Change = "refresh" | "reverse" | "page";
const change = async (page: Page, name: Change) => {
  await page.evaluate((name) => window.__prices[name](), name);
  await settled(page);
};
const field = (page: Page) => page.getByRole("textbox", { name: "Price a", exact: true });
const saved = (page: Page) => page.evaluate(() => window.__prices.saved);
const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName);
/** A person selects the price and types the first digit of the new one. */
const beginTyping = async (page: Page) => {
  await field(page).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("4");
};

for (const table of ["Table", "DataTable"] as const) {
  for (const cells of ["signal", "columns", "row"] as const)
    test(`${table}, ${cells}: a refresh replaces the input a person types in, and development names the column once`, async () => {
      await withList({ table, cells }, async (page, warnings) => {
        for (let attempt = 0; attempt < 2; attempt++) {
          await beginTyping(page);
          await change(page, "refresh");
          await page.keyboard.type("2");
          expect(await focused(page)).toBe("BODY");
          expect(await field(page).inputValue()).not.toContain("42");
        }
        // Chromium sends blur to an input that leaves the page, so the half-typed value is saved; WebKit sends none.
        expect(await saved(page)).toEqual(browserName === "chromium" ? ["a=4", "a=4"] : []);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toStartWith(`${table} "Prices": the column "Price" rendered again while a person was typing in it`);
      });
    });

  test(`${table}: the safe cell keeps the input, its text and the focus through every change`, async () => {
    await withList({ table, cells: "safe" }, async (page, warnings) => {
      await page.getByRole("button", { name: "Edit a" }).click();
      await beginTyping(page);
      await change(page, "refresh");
      expect(await focused(page)).toBe("Price a");
      await page.keyboard.type("2");
      await change(page, "refresh");
      expect(await field(page).inputValue()).toBe("42");
      expect(await saved(page)).toEqual([]);
      await page.keyboard.press("Tab");
      await settled(page);
      expect(await saved(page)).toEqual(["a=42"]);
      expect(await page.getByRole("button", { name: "Edit a" }).textContent()).toBe("42.00");
      expect(warnings).toEqual([]);
    });
  });

  test(`${table}: an input the app closes while it has the focus is no warning`, async () => {
    await withList({ table, cells: "safe" }, async (page, warnings) => {
      await page.getByRole("button", { name: "Edit a" }).click();
      await field(page).click();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Edit a" }).waitFor();
      expect(await field(page).count()).toBe(0);
      expect(warnings).toEqual([]);
    });
  });

  for (const unkeyed of [false, true])
    for (const act of ["remove", "reverse", "page"] as const)
      test(`${table}, ${unkeyed ? "rows without a key" : "keyed rows"}: ${act} is no warning`, async () => {
        await withList({ table, cells: "row", unkeyed }, async (page, warnings) => {
          await field(page).click();
          if (act === "remove") {
            await page.evaluate(() => window.__prices.remove("a"));
            await settled(page);
          } else await change(page, act);
          expect(await field(page).count()).toBe(act === "reverse" ? 1 : 0);
          expect(warnings).toEqual([]);
        });
      });

  test(`${table}, rows without a key: a new object for the same record is a replaced cell`, async () => {
    await withList({ table, cells: "row", unkeyed: true }, async (page, warnings) => {
      await beginTyping(page);
      await change(page, "refresh");
      // `Table` hands the focus of a row that went to the new row's input; the text is gone all the same.
      expect(await focused(page)).toBe(table === "Table" ? "Price a" : "BODY");
      expect(await field(page).inputValue()).not.toBe("4");
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('the column "Price"');
    });
  });

  test(`${table}: a person who has left the input is no warning, also when leaving saves and renders the cell again`, async () => {
    await withList({ table, cells: "row" }, async (page, warnings) => {
      await beginTyping(page);
      await page.keyboard.type("2");
      await page.getByRole("button", { name: "Elsewhere" }).click();
      await settled(page);
      expect(await saved(page)).toEqual(["a=42"]);
      expect(await field(page).inputValue()).toBe("42.00");
      await change(page, "refresh");
      expect(warnings).toEqual([]);
    });
  });

  for (const [control, role] of [
    ["select", "combobox"],
    ["textarea", "textbox"],
    ["contenteditable", "textbox"],
  ] as const)
    test(`${table}: a focused ${control} counts as an input`, async () => {
      await withList({ table, cells: "signal", control }, async (page, warnings) => {
        await page.getByRole(role, { name: "Price a", exact: true }).focus();
        await change(page, "refresh");
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('the column "Price"');
      });
    });
}
