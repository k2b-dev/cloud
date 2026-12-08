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
        window.__observedInDelivery = [];
        let delivering = false;
        window.ResizeObserver = class extends window.ResizeObserver {
          constructor(callback: ResizeObserverCallback) {
            super((entries, observer) => {
              delivering = true;
              callback(entries, observer);
              delivering = false;
            });
          }
          override observe(target: Element, options?: ResizeObserverOptions) {
            if (delivering) window.__observedInDelivery.push(target.className || target.tagName);
            super.observe(target, options);
          }
        };
      },
      { virtual, keyed },
    );
    await page.addScriptTag({ content: client });
    await settled(page);
    await run(page);
    // A box first observed inside a delivery can stay undelivered, which WebKit reports now and then as a loop error.
    expect(await page.evaluate(() => window.__observedInDelivery)).toEqual([]);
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
        // The context menu belongs to the stable row surface, outside the app's rebuilt cell contents.
        await row.dispatchEvent("contextmenu", { clientX: 60, clientY: 100 });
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
        await row.getByRole("button", { name: "Actions r1" }).click();
        await page.getByRole("menuitem", { name: "Inspect Updated entry" }).waitFor();
      });
    });

    test(`keyed Table at ${width}, virtual=${virtual}: callbacks receive current app objects and unchanged rows skip cell rendering`, async () => {
      await withPage(width, virtual, true, async (page) => {
        const identity = () =>
          page.evaluate((phone) => {
            const state = window.__keyedTable;
            const seen = phone ? state.phoneRows : state.cellRows;
            const links = document.querySelectorAll<HTMLAnchorElement>(phone ? ".k2-table-phone a.k2-row-open" : "tbody a.k2-row-open");
            return (
              links.length > 0 &&
              [...links].every((link) => {
                const row = state.rows().find((row) => `#${row.id}` === link.getAttribute("href"));
                return row !== undefined && seen.get(row.id) === row;
              })
            );
          }, width === 390);
        expect(await identity()).toBe(true);
        const renders = () =>
          page.evaluate((phone) => [...(phone ? window.__keyedTable.phoneRendered : window.__keyedTable.rendered)], width === 390);
        const counts = await renders();
        await page.evaluate(() => window.__keyedTable.replace([...window.__keyedTable.rows()]));
        await settled(page);
        expect(await renders()).toEqual(counts);
        await page.evaluate(() =>
          window.__keyedTable.replace(window.__keyedTable.rows().map((row) => (row.id === "r1" ? { ...row } : row))),
        );
        await settled(page);
        expect(await renders()).toEqual(counts.map(([id, count]) => [id, count + (id === "r1" ? 1 : 0)]));
        await page.evaluate(() => window.__keyedTable.replace(window.__keyedTable.rows().map((row) => ({ ...row }))));
        await settled(page);
        expect(await identity()).toBe(true);
      });
    });

    test(`keyed Table at ${width}, virtual=${virtual}: replacing a row rebuilds its app-owned cell controls`, async () => {
      await withPage(width, virtual, true, async (page) => {
        const row = page.locator(`${root} ${rowSelector}`).filter({ has: page.locator('a[href="#r1"]') });
        const original = await row.elementHandle();
        const control = await row.getByRole("button", { name: "Edit r1" }).elementHandle();
        await control?.focus();
        await page.evaluate(() =>
          window.__keyedTable.replace(window.__keyedTable.rows().map((row) => (row.id === "r1" ? { ...row, name: "Edited" } : row))),
        );
        await settled(page);
        expect(await original?.evaluate((element) => element.isConnected)).toBe(true);
        expect(await control?.evaluate((element) => element.isConnected)).toBe(false);
        expect(await row.getByRole("button", { name: "Edit r1" }).textContent()).toBe("Edited");
      });
    });

    test(`keyed Table at ${width}, virtual=${virtual}: unchanged rows keep callback results and mark nodes`, async () => {
      await withPage(width, virtual, true, async (page) => {
        await page.evaluate(() => window.__keyedTable.decorate(true));
        await settled(page);
        const mark = width === 1440 ? await page.getByRole("img", { name: "Mark r1", exact: true }).elementHandle() : undefined;
        const calls = await page.evaluate(() => [...window.__keyedTable.callbacks]);
        await page.evaluate(() => window.__keyedTable.replace([...window.__keyedTable.rows()]));
        await settled(page);
        expect(await page.evaluate(() => [...window.__keyedTable.callbacks])).toEqual(calls);
        if (width === 1440) expect(await mark?.evaluate((node) => node.isConnected)).toBe(true);
      });
    });

    test(`keyed Table at ${width}, virtual=${virtual}: group heads and actions survive refreshes`, async () => {
      await withPage(width, virtual, true, async (page) => {
        await page.evaluate(() => window.__keyedTable.group("Initial group"));
        await settled(page);
        const action = page.getByRole("button", { name: "Group action", exact: true }).filter({ visible: true });
        const original = await action.elementHandle();
        await action.focus();
        await page.evaluate(() => window.__keyedTable.replace(window.__keyedTable.rows().map((row) => ({ ...row }))));
        await settled(page);
        expect(await original?.evaluate((node) => node.isConnected && node === document.activeElement)).toBe(true);
        await page.evaluate(() => {
          window.__keyedTable.group("Updated group");
          window.__keyedTable.replace(window.__keyedTable.rows().slice(0, -1));
        });
        await settled(page);
        expect(await original?.evaluate((node) => node.isConnected && node === document.activeElement)).toBe(true);
        const head = page.locator(width === 390 ? ".k2-table-phone .k2-group-row" : "tbody tr[data-group]");
        expect(await head.textContent()).toContain("Updated group");
        expect(await head.textContent()).toContain("99");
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

for (const width of [1440, 390])
  test(`keyed Table at ${width}: paging and virtual can toggle in both directions`, async () => {
    await withPage(width, false, true, async (page) => {
      const root = width === 390 ? ".k2-table-phone" : "tbody";
      const row = page.locator(`${root} ${width === 390 ? ".k2-row" : "tr"}`).filter({ has: page.locator('a[href="#r1"]') });
      for (const mode of ["virtual", "plain", "paging", "plain"] as const) {
        await page.evaluate((mode) => window.__keyedTable.mode(mode), mode);
        await settled(page);
        const original = await row.elementHandle();
        await page.evaluate(
          (mode) =>
            window.__keyedTable.replace(
              window.__keyedTable.rows().map((entry) => (entry.id === "r1" ? { ...entry, name: `Mode ${mode}` } : entry)),
            ),
          mode,
        );
        await settled(page);
        expect(await original?.evaluate((element) => element.isConnected)).toBe(true);
        expect(await row.textContent()).toContain(`Mode ${mode}`);
      }
    });
  });

for (const width of [1440, 390])
  for (const virtual of [false, true])
    test(`duplicate row keys at ${width}, virtual=${virtual}: first row wins and development warns once`, async () => {
      await withPage(width, virtual, true, async (page) => {
        const warnings: string[] = [];
        page.on("console", (message) => {
          if (message.type() === "warning") warnings.push(message.text());
        });
        for (let attempt = 0; attempt < 2; attempt++) {
          await page.evaluate(() => {
            const first = window.__keyedTable.rows()[0]!;
            window.__keyedTable.replace([first, { ...first, name: "Duplicate entry" }]);
          });
          await settled(page);
        }
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("r0");
        const entries = page.locator(width === 390 ? ".k2-table-phone .k2-row" : "tbody tr").filter({ has: page.locator('a[href="#r0"]') });
        expect(await entries.count()).toBe(1);
        expect(await entries.textContent()).toContain("Entry 0");
        expect(await entries.textContent()).not.toContain("Duplicate entry");
        await (width === 390 ? entries.getByRole("checkbox") : page.getByRole("checkbox", { name: "All entries", exact: true })).check();
        expect(await page.evaluate(() => window.__keyedTable.selected())).toEqual(["r0"]);
      });
    });

for (const virtual of [false, true])
  test(`keyed Table virtual=${virtual}: tree semantics change with the row shape`, async () => {
    await withPage(1440, virtual, true, async (page) => {
      const row = page.locator("tbody tr").filter({ has: page.locator('a[href="#r1"]') });
      const plain = await row.elementHandle();
      await page.evaluate(() => window.__keyedTable.tree(true));
      await settled(page);
      expect(await row.getAttribute("data-tree-row")).toBe("");
      expect(await row.getAttribute("aria-level")).toBe("1");
      expect(await plain?.evaluate((node) => node.isConnected)).toBe(false);
      const tree = await row.elementHandle();
      await row.focus();
      await page.evaluate(() => window.__keyedTable.replace(window.__keyedTable.rows().map((row) => ({ ...row }))));
      await settled(page);
      expect(await tree?.evaluate((node) => node.isConnected && node === document.activeElement)).toBe(true);
      await page.evaluate(() => window.__keyedTable.tree(false));
      await settled(page);
      expect(await row.getAttribute("data-tree-row")).toBeNull();
      expect(await row.getAttribute("aria-level")).toBeNull();
    });
  });

for (const virtual of [false, true])
  test(`duplicate row keys in a tree, virtual=${virtual}: the keyboard walks the rows that show`, async () => {
    await withPage(1440, virtual, true, async (page) => {
      await page.evaluate(() => {
        window.__keyedTable.tree(true);
        const [r0, r1, r2] = window.__keyedTable.rows();
        window.__keyedTable.replace([r0!, r1!, { ...r1!, name: "Duplicate entry" }, r2!]);
      });
      await settled(page);
      const rows = page.locator("tbody tr[data-tree-row]");
      expect(await rows.evaluateAll((all) => all.map((row) => row.querySelector("a")?.getAttribute("href")))).toEqual([
        "#r0",
        "#r1",
        "#r2",
      ]);
      const open = () => page.evaluate(() => document.activeElement?.closest("tr")?.querySelector("a")?.getAttribute("href"));
      await rows.nth(1).focus();
      await page.keyboard.press("ArrowDown");
      expect(await open()).toBe("#r2");
      await page.keyboard.press("ArrowUp");
      expect(await open()).toBe("#r1");
      await page.keyboard.press("ArrowUp");
      expect(await open()).toBe("#r0");
      expect(await rows.evaluateAll((all) => all.map((row) => [row.ariaPosInSet, row.ariaSetSize]))).toEqual([
        ["1", "3"],
        ["2", "3"],
        ["3", "3"],
      ]);
    });
  });

test("Table without rowKey remounts rows on replacement", async () => {
  await withPage(1440, false, false, async (page) => {
    const original = await page.locator("tbody tr").first().elementHandle();
    expect(await page.locator("tbody tr").first().textContent()).toBe("1: Entry 0");
    await page.evaluate(() => window.__keyedTable.replace(window.__keyedTable.rows().map((entry) => ({ ...entry }))));
    expect(await original?.evaluate((element) => element.isConnected)).toBe(false);
  });
});
