import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-scroll-work.client";

// A scroll step costs what its new rows cost (#7645): the rows that stay in the window do nothing. The page counts every
// memo and effect that stood before a step and ran in it. A higher window holds more rows that stay, so the same steps in
// both must cost the same. It counts work and not time, so it says the same on every machine.

const css = readFileSync(join(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-table-scroll-work.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const rowsOf = { table: ".k2-table > tbody > tr[data-virtual-index]", phone: ".k2-table-phone [data-virtual-index]" };
const withPage = async (query: string, width: number, height: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height } });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  try {
    await page.route("http://work.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      }),
    );
    await page.goto(`http://work.test/?${query}`);
    await page.addScriptTag({ content: client });
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Scrolls ten times by five rows, away from both ends, and returns the rows in the window and the work of the ten steps. */
const scrollWork = async (query: string, width: number, height: number) => {
  let result: { rows: number; first: number; work: Awaited<ReturnType<Window["__work"]["count"]>> } = {
    rows: 0,
    first: 0,
    work: { runs: {}, reads: 0 },
  };
  await withPage(query, width, height, async (page) => {
    const form = width < 480 ? "phone" : "table";
    result = await page.evaluate(
      async ({ selector, scroller }) => {
        const view = document.querySelector<HTMLElement>(scroller);
        const pitch = document.querySelector(selector)?.getBoundingClientRect().height ?? 0;
        if (!view || !pitch) throw new Error("no row to scroll");
        const to = (place: number) => () => {
          view.scrollTop = place * 5 * pitch;
          view.dispatchEvent(new Event("scroll"));
        };
        // the first steps still learn what the first rows did not say
        await window.__work.count([to(10), to(11), to(12)]);
        const work = await window.__work.count(Array.from({ length: 10 }, (_, index) => to(13 + index)));
        const rows = document.querySelectorAll<HTMLElement>(selector);
        return { rows: rows.length, first: Number(rows[0]?.dataset.virtualIndex), work };
      },
      { selector: rowsOf[form], scroller: form === "phone" ? ".k2-pane > .k2-scroll" : ".k2-table-scroll" },
    );
  });
  return result;
};

for (const [label, query, width] of [
  ["one text in a cell", "one", 1440],
  ["two texts in a cell", "two", 1440],
  ["the phone form", "one", 390],
] as const)
  test(`${label}: the rows that stay in the window do nothing while it scrolls`, async () => {
    const low = await scrollWork(query, width, 500);
    const high = await scrollWork(query, width, 1100);
    // both scrolled to the same place, one with many more rows that stay
    expect(low.first).toBeGreaterThan(90);
    expect(high.first).toBe(low.first);
    expect(high.rows).toBeGreaterThan(low.rows + 7);
    expect(Object.keys(low.work.runs).length).toBeGreaterThan(0);
    expect(high.work.runs).toEqual(low.work.runs);
    // on the phone the list around the rows reads all of them once, to put them in their places
    if (width >= 480) expect(high.work.reads).toBe(low.work.reads);
  });

const cells = (page: Page, index: number) =>
  page
    .locator(`.k2-table > tbody > tr`, { has: page.locator(`a[href="#E-${index}"]`) })
    .locator("td")
    .allTextContents();
const scrollTo = async (page: Page, top: number) => {
  await page.locator(".k2-table-scroll").evaluate((view, top) => {
    view.scrollTop = top;
  }, top);
  await settled(page);
};

for (const [query, person] of [
  ["one", "Person 3"],
  ["two", "Person 3Team 3"],
] as const)
  test(`${query}: a row in the window shows its new object, new columns and its cells after the window comes back`, () =>
    withPage(query, 1440, 700, async (page) => {
      expect(await cells(page, 3)).toEqual(["Entry 3", person]);
      await page.evaluate(() => window.__work.rename(3, "Renamed"));
      expect(await cells(page, 3)).toEqual(["Renamed", person]);
      await page.evaluate(() => window.__work.showTeam(true));
      expect(await cells(page, 3)).toEqual(["of Team 3", "Renamed", person]);
      // out of the window, changed there, and back
      await scrollTo(page, 8000);
      expect(await page.locator('a[href="#E-3"]').count()).toBe(0);
      await page.evaluate(() => window.__work.rename(3, "Renamed again"));
      await scrollTo(page, 0);
      expect(await cells(page, 3)).toEqual(["of Team 3", "Renamed again", person]);
      // all rows, then the window again: the row stands all the time and follows its object in both
      for (const [on, name] of [
        [false, "Without a window"],
        [true, "With a window"],
      ] as const) {
        await page.evaluate((on) => window.__work.window(on), on);
        await settled(page);
        await page.evaluate((name) => window.__work.rename(3, name), name);
        expect(await cells(page, 3)).toEqual(["of Team 3", name, person]);
        await page.evaluate((shown) => window.__work.showTeam(shown), !on);
        expect(await cells(page, 3)).toEqual(on ? [name, person] : ["of Team 3", name, person]);
        await page.evaluate(() => window.__work.showTeam(true));
      }
    }));

for (const [query, person] of [
  ["one", "Person 3"],
  ["two", "Person 3Team 3"],
] as const)
  for (const [label, count] of [
    ["that keeps the rows drawn", 400],
    ["with skeletons in between", 3],
  ] as const)
    test(`${query}: a row follows its object during and after a reload ${label}`, () =>
      withPage(query, 1440, 700, async (page) => {
        await page.evaluate((count) => window.__work.load(count), count);
        await settled(page);
        expect(await page.locator(".k2-table tr[data-loading]").count()).toBeGreaterThan(0);
        await page.evaluate(() => window.__work.rename(3, "Changed while it loads"));
        await page.evaluate(() => window.__work.load(undefined));
        await settled(page);
        expect(await cells(page, 3)).toEqual(["Changed while it loads", person]);
        await page.evaluate(() => window.__work.rename(3, "Changed after it"));
        expect(await cells(page, 3)).toEqual(["Changed after it", person]);
        await page.evaluate(() => window.__work.showTeam(true));
        expect(await cells(page, 3)).toEqual(["of Team 3", "Changed after it", person]);
      }));
