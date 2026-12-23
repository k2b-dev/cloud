import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-table-flow.demo";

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

test("table group handoff: a retry with a whole page of closed tiles leaves focus on the last group of that page", async () => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 740 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    const table = page.getByRole("table", { name: "Basen neben Inhalt" });
    for (const name of ["Anna Berg", "Gruppe 1"]) await table.getByRole("button", { name, exact: true }).press("Enter");
    await page.evaluate(() => window.__tableFlow.tiles(true));
    const tiles = page.getByRole("list", { name: "Kacheln" });
    await tiles.locator(".k2-tile-end-page button").press("Enter");
    const group = tiles.getByRole("button", { name: "Gruppe 1", exact: true });
    await group.waitFor();
    await settled(page);
    expect(await group.getAttribute("aria-expanded")).toBe("false");
    expect(await group.evaluate((el) => el === document.activeElement)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("scheduled work scrolls away, then column and group heads stick. Linked titles and folds have independent targets", async () => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 740 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    const pane = page.locator(".k2-pane", { hasText: "Nur Beträge, keine Werte." }).locator(":scope > .k2-scroll");
    const table = page.getByRole("table", { name: "Basen neben Inhalt" });
    const header = table.locator("thead");
    const first = table.locator("tr[data-group] > td").first();
    const top = async (el: typeof pane) => Math.round((await el.boundingBox())!.y);
    const origin = await top(pane);
    const start = await top(header);
    expect(start).toBeGreaterThan(origin + 90);
    await pane.evaluate((el) => el.scrollBy(0, 53));
    await settled(page);
    expect(await top(header)).toBe(start - 53);
    await pane.evaluate((el) => el.scrollTo(0, 900));
    await settled(page);
    expect(await top(header)).toBe(origin);
    expect(await top(first)).toBe(origin + Math.round((await header.boundingBox())!.height));
    const link = first.getByRole("link", { name: "Anna Berg" });
    const button = first.getByRole("button", { name: "Anna Berg" });
    expect(await first.locator("button a,a button").count()).toBe(0);
    expect(await first.textContent()).toContain("100");
    expect(await first.textContent()).toContain("24 MB");
    await hoverInPlace(link);
    await settled(page);
    expect(await link.evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("underline");
    await link.click();
    expect(await button.getAttribute("aria-expanded")).toBe("true");
    await pane.evaluate((el) => el.scrollTo(0, 4850));
    await settled(page);
    const second = table.getByRole("button", { name: "Gruppe 1", exact: true });
    await second.waitFor({ state: "attached" });
    expect(await top(second.locator("xpath=ancestor::td"))).toBe((await top(header)) + 36);
    await pane.evaluate((el) => el.scrollTo(0, 750));
    await page.evaluate(() => window.__tableFlow.head(false));
    await settled(page);
    expect(await top(first)).toBe(origin);
    await pane.evaluate((el) => el.scrollTo(0, 0));
    await settled(page);
    await button.focus();
    await button.press("Enter");
    expect(await button.getAttribute("aria-expanded")).toBe("false");
    expect(await button.evaluate((el) => document.activeElement === el)).toBeTrue();
    expect(await table.getByText("Basis 0", { exact: true }).count()).toBe(0);
    await page.evaluate(() => window.__tableFlow.tiles(true));
    const tiles = page.getByRole("list", { name: "Kacheln" });
    const toggle = tiles.getByRole("button", { name: "Anna Berg" });
    expect(await toggle.getAttribute("aria-expanded")).toBe("false");
    const retry = tiles.locator(".k2-tile-end-page button");
    await retry.waitFor();
    expect(await page.evaluate(() => window.__tableFlow.attempts())).toBe(1);
    await toggle.click();
    expect(await tiles.locator(".k2-tile").count()).toBe(12);
    await pane.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await retry.click();
    await tiles.getByText("Basis 99", { exact: true }).waitFor({ state: "attached" });
    expect(await tiles.getByRole("link", { name: "Anna Berg" }).count()).toBe(1);
    expect(await tiles.getByRole("button", { name: "Gruppe 1" }).count()).toBe(1);
    expect(await page.evaluate(() => window.__tableFlow.attempts())).toBe(2);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);
