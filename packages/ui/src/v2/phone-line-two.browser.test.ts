import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-phone-line-two.client";

// The second line of a phone row (test/v2-phone-line-two.client.tsx): where nothing stands at its end, it runs on to the
// end of the row, below the time of the first line. Marks that show nothing (`marks={done && <Chip/>}`) are nothing too.
// Where a chip or a shortcut stands at its end, the line ends before it.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-phone-line-two.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const nothing = [
  "none",
  "marks-false",
  "marks-empty-text",
  "marks-show",
  "marks-list",
  "marks-tools",
  "marks-inline",
  "marks-nested",
  "menu",
  "menu-marks-false",
];

for (const query of ["", "?icon"])
  test(`a finger's screen${query && ", with a sign before each row"}: line 2 ends with the row, or before what stands at its end`, async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 1600 }, hasTouch: true });
    page.setDefaultTimeout(2000);
    const errors = pageErrors(page);
    try {
      await page.route("http://line-two.test/**", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
        }),
      );
      await page.goto(`http://line-two.test/${query}`);
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Mounted === true);
      await settled(page);
      const found = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>("[data-case]")].map((each) => {
          const row = each.querySelector<HTMLElement>(".k2-table-phone .k2-row")!;
          const right = (selector: string) => row.querySelector(selector)!.getBoundingClientRect().right;
          const edge = row.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(row).paddingRight);
          const beside = [...row.querySelectorAll<HTMLElement>(".k2-chip, .k2-row-end > .k2-btn")]
            .map((part) => part.getBoundingClientRect())
            .filter((box) => box.width > 0);
          return {
            name: each.dataset.case!,
            // how far line 2 ends before the row's end, and before what stands beside it
            short: Math.round(edge - right(".k2-row-l2")),
            free: beside.length ? Math.round(Math.min(...beside.map((box) => box.left)) - right(".k2-row-l2")) : undefined,
            timeEnds: Math.round(edge - right(".k2-row-time")),
          };
        }),
      );
      const row = (name: string) => found.find((each) => each.name === name)!;
      for (const name of nothing) expect([name, row(name).short, row(name).timeEnds]).toEqual([name, 0, 0]);
      for (const name of ["chip", "shortcut", "shortcut-marks-false"])
        expect([name, row(name).free !== undefined && row(name).free! >= 4]).toEqual([name, true]);
      // the end, the states and the note of a row that hold nothing keep no room either
      const places = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>("[data-row]")].map((each) => {
          const row = each.querySelector<HTMLElement>(".k2-row")!;
          const boxes = [row, row.querySelector(".k2-row-l1")!, row.querySelector(".k2-row-l2")!].map((part) =>
            part.getBoundingClientRect(),
          );
          return [each.dataset.row, ...boxes.map((box) => `${Math.round(box.width)} × ${Math.round(box.height)}`)];
        }),
      );
      expect(places.length).toBe(6);
      for (const [name, ...sizes] of places) expect([name, sizes]).toEqual([name, places[0]!.slice(1)]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 20_000);
