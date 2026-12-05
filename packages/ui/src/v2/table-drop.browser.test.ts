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
