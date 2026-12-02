import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-keyed-rows.client";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-table-keyed-rows.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => browser?.close());

const withPage = async (width: number, virtual: boolean, keyed: boolean, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><style>${css}html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate(
      (config) => {
        window.__keyedTableConfig = config;
      },
      { virtual, keyed },
    );
    await page.addScriptTag({ content: client });
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

for (const width of [1440, 390])
  for (const virtual of [false, true]) {
    const root = width === 390 ? ".k2-table-phone" : "tbody";
    const rowSelector = width === 390 ? ".k2-row" : "tr";
    test(`keyed Table at ${width}, virtual=${virtual}: refresh retains rows, controls, focus and menus`, async () => {
      await withPage(width, virtual, true, async (page) => {
        const row = page.locator(`${root} ${rowSelector}`).filter({ has: page.locator('a[href="#r1"]') });
        const link = row.locator('a[href="#r1"]');
        const original = await row.elementHandle();
        const control = await link.elementHandle();
        if (!original || !control) throw new Error("row/control missing");
        await link.focus();
        await page.evaluate(() => window.__keyedTable.replace(window.__keyedTable.rows().map((entry) => ({ ...entry }))));
        await settled(page);
        expect(await original.evaluate((element) => element.isConnected)).toBe(true);
        expect(await control.evaluate((element) => element === document.activeElement)).toBe(true);
        const trigger = row.getByRole("button", { name: "Actions r1" });
        await trigger.click();
        const menu = page.getByRole("menu");
        await menu.waitFor();
        const opened = await menu.elementHandle();
        await page.evaluate(() => window.__keyedTable.replace(window.__keyedTable.rows().map((entry) => ({ ...entry }))));
        await settled(page);
        expect(await original.evaluate((element) => element.isConnected)).toBe(true);
        expect(await opened?.evaluate((element) => element.isConnected && element.getClientRects().length > 0)).toBe(true);
        await page.keyboard.press("Escape");
        await link.focus();
        await page.evaluate(() =>
          window.__keyedTable.replace(
            window.__keyedTable.rows().map((entry) => (entry.id === "r1" ? { ...entry, name: "Updated entry", value: 101 } : entry)),
          ),
        );
        await settled(page);
        expect(await row.textContent()).toContain("Updated entry");
        expect(await row.textContent()).toContain("101");
        expect(await control.evaluate((element) => element === document.activeElement)).toBe(true);
        await trigger.click();
        await page.getByRole("menuitem", { name: "Inspect Updated entry" }).waitFor();
      });
    });

    test(`keyed Table at ${width}, virtual=${virtual}: add, remove and reorder retain the surviving rows`, async () => {
      await withPage(width, virtual, true, async (page) => {
        const rows = page.locator(`${root} ${rowSelector}:has(a.k2-row-open)`);
        const row = (id: string) => rows.filter({ has: page.locator(`a[href="#${id}"]`) });
        const mounted = await rows.elementHandles();
        const before = await Promise.all([row("r0").elementHandle(), row("r1").elementHandle(), row("r2").elementHandle()]);
        await row("r1").locator("a.k2-row-open").focus();
        await page.evaluate(() => {
          const entries = window.__keyedTable.rows();
          window.__keyedTable.replace([entries[1]!, entries[2]!, { id: "new", name: "New entry", value: -1 }, ...entries.slice(3)]);
        });
        await settled(page);
        expect(await before[0]?.evaluate((element) => element.isConnected)).toBe(false);
        expect(await before[1]?.evaluate((element) => element.isConnected)).toBe(true);
        expect(await before[2]?.evaluate((element) => element.isConnected)).toBe(true);
        expect(await row("new").count()).toBe(1);
        expect(
          (await Promise.all(mounted.map((handle) => handle.evaluate((element) => element.isConnected)))).filter(Boolean),
        ).toHaveLength(mounted.length - 1);
        expect(await rows.count()).toBe(mounted.length);
        expect(await rows.first().textContent()).toContain("Entry 1");
        expect(
          await row("r1")
            .locator("a.k2-row-open")
            .evaluate((element) => element === document.activeElement),
        ).toBe(true);
        await row("r1").getByRole("checkbox").check();
        await page.evaluate(() => window.__keyedTable.replace(window.__keyedTable.rows().map((entry) => ({ ...entry }))));
        await settled(page);
        expect(await page.evaluate(() => window.__keyedTable.selected())).toEqual(["r1"]);
        expect(await row("r1").getByRole("checkbox").isChecked()).toBe(true);
        await row("r1").locator("a.k2-row-open").focus();
        await page.evaluate(() => {
          const entries = window.__keyedTable.rows();
          window.__keyedTable.replace([entries[1]!, entries[0]!, ...entries.slice(2)]);
        });
        await settled(page);
        expect(await rows.first().textContent()).toContain("Entry 2");
        expect(await rows.nth(1).textContent()).toContain("Entry 1");
        expect(await before[1]?.evaluate((element) => element.isConnected && element.contains(document.activeElement))).toBe(true);
        if (virtual) {
          await row("r1").locator("a.k2-row-open").focus();
          await page.locator(width === 390 ? ".k2-pane > .k2-scroll" : ".k2-table-scroll").evaluate((element) => {
            element.scrollTop = 5000;
          });
          await settled(page);
          await page.evaluate(() => window.__keyedTable.replace(window.__keyedTable.rows().map((entry) => ({ ...entry }))));
          await settled(page);
          expect(await rows.count()).toBeLessThanOrEqual(31);
          expect(await row("r99").count()).toBe(1);
          expect(await before[1]?.evaluate((element) => element.isConnected && element.contains(document.activeElement))).toBe(true);
          await page.evaluate(() => {
            const entries = window.__keyedTable.rows();
            const focused = entries.find((entry) => entry.id === "r1")!;
            const rest = entries.filter((entry) => entry.id !== "r1");
            window.__keyedTable.replace([...rest.slice(0, 50), focused, ...rest.slice(50)]);
          });
          await settled(page);
          expect(await before[1]?.evaluate((element) => element.isConnected && element.contains(document.activeElement))).toBe(true);
          expect(await rows.count()).toBeLessThanOrEqual(31);
        }
      });
    });
  }

test("Table without rowKey remounts rows on replacement", async () => {
  await withPage(1440, false, false, async (page) => {
    const original = await page.locator("tbody tr").first().elementHandle();
    expect(await page.locator("tbody tr").first().textContent()).toBe("1: Entry 0");
    await page.evaluate(() => window.__keyedTable.replace(window.__keyedTable.rows().map((entry) => ({ ...entry }))));
    expect(await original?.evaluate((element) => element.isConnected)).toBe(false);
  });
});
