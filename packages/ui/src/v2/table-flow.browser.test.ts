import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-table-flow.demo";
import { windowedTableAlone } from "./behavior/table-alone";

// A windowed table beside other content in a pane flows with the pane, as the sections around it do; only a table that
// fills its pane alone scrolls itself (#6124). Before, the one beside a section got only the height the section left
// and showed its head and a sliver of a row.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [bundle, markup, browser] = await Promise.all([demoBundle("../v2-table-flow"), serverMarkup("../v2-table-flow"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** How the table and its pane scroll: each one's scroll of its own, the table's height and the rows it drew. */
const scrolls = (page: Page, label: string) =>
  page.evaluate((label) => {
    const table = document.querySelector(`table[aria-label="${label}"]`)!.closest<HTMLElement>(".k2-table-scroll")!;
    const column = table.closest<HTMLElement>(".k2-pane > .k2-scroll")!;
    return {
      table: table.scrollHeight - table.clientHeight,
      pane: column.scrollHeight - column.clientHeight,
      height: table.getBoundingClientRect().height,
      drawn: table.querySelectorAll("tbody tr[data-virtual-index]").length,
    };
  }, label);

test("the stylesheet and the engine take one rule for a table that scrolls itself", () => {
  expect(css).toContain(`.k2-ui ${windowedTableAlone} {`);
});

for (const width of [1440, 1024])
  for (const mount of [false, true])
    test(`${width} px, ${mount ? "mounted" : "as the server sent it"}: beside a section the table flows with its pane, alone it scrolls itself`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(3000);
      const errors = pageErrors(page);
      try {
        await page.setContent(
          `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
        );
        if (mount) {
          await page.addScriptTag({ content: bundle });
          await page.waitForFunction(() => window.__mounted === true);
        }
        await settled(page);
        const beside = await scrolls(page, "Basen neben Inhalt");
        // no box of its own: the table is as tall as its rows, and the pane scrolls it
        expect(beside.table).toBeLessThanOrEqual(1);
        expect(beside.pane).toBeGreaterThan(1000);
        expect(beside.height).toBeGreaterThan(600);
        const alone = await scrolls(page, "Basen allein");
        expect(alone.table).toBeGreaterThan(1000);
        expect(alone.pane).toBeLessThanOrEqual(1);
        expect(alone.height).toBeGreaterThan(600);
        if (mount) {
          // both still draw only the rows in view and a few around them
          expect(beside.drawn).toBeLessThan(100);
          expect(alone.drawn).toBeLessThan(100);
          // scrolled with its pane, the table draws on to its last row, and the note under it follows
          const column = page.locator(".k2-pane", { hasText: "Nur Beträge, keine Werte." }).locator(":scope > .k2-scroll");
          for (let step = 0; step < 40 && (await page.getByText("Basis 399", { exact: true }).count()) === 0; step++) {
            await column.evaluate((element) => element.scrollBy(0, element.clientHeight));
            await settled(page);
          }
          await page.getByText("Basis 399", { exact: true }).first().waitFor({ state: "attached" });
          await column.evaluate((element) => element.scrollTo(0, element.scrollHeight));
          await settled(page);
          const note = await page.getByText("Nur Beträge, keine Werte.", { exact: true }).boundingBox();
          const last = await page.getByText("Basis 399", { exact: true }).first().boundingBox();
          expect(note!.y).toBeGreaterThan(last!.y);
          expect(note!.y + note!.height).toBeLessThanOrEqual(900);
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });
