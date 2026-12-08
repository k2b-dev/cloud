import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-lead-centre.client";

// The sign of a one-line row stands in the middle of its line, and the last row of a virtual list or table draws no line
// below it, wherever the list ends (#5221).
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-lead-centre.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, form: "rows" | "list" | "table", count: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 700 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.route("https://lead.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="de"><head><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      }),
    );
    await page.goto(`https://lead.test/#count=${count}`);
    await page.evaluate((form) => {
      window.__leadForm = form;
    }, form);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** How far the sign of each row stands from the middle of its title's line, in px, and the row's height. */
const signs = (page: Page) =>
  page.locator(".k2-row").evaluateAll((rows) =>
    rows.map((row) => {
      const sign = row.querySelector(".k2-row-lead > :is(.k2-mk, .k2-av, .k2-icon)")!.getBoundingClientRect();
      const line = row.querySelector(".k2-row-title")!.getClientRects()[0]!;
      const time = row.querySelector(".k2-row-time");
      return {
        height: Math.round(row.getBoundingClientRect().height),
        off: Math.abs((sign.top + sign.bottom) / 2 - (line.top + line.bottom) / 2),
        inside: sign.top >= row.getBoundingClientRect().top && sign.bottom <= row.getBoundingClientRect().bottom,
        time: time !== null,
      };
    }),
  );

for (const width of [1440, 390]) {
  test(`${width}: the sign of a one-line row stands in the middle of its line`, async () => {
    await withPage(width, "rows", 0, async (page) => {
      const rows = await signs(page);
      console.info("lead centre", width, JSON.stringify(rows));
      for (const row of rows) {
        expect(row.off).toBeLessThanOrEqual(0.5);
        expect(row.inside).toBe(true);
      }
      // a row keeps its height: 44 with a mark (56 on the phone), 40 without (60 on the phone); in a group a row with a
      // face stands on the face, which beside marks takes their size
      expect(rows.map((row) => row.height)).toEqual(width === 390 ? [56, 56, 60, 60, 56, 40, 24] : [44, 44, 40, 40, 44, 24, 24]);
    });
  });

  for (const form of ["list", "table"] as const)
    for (const count of [3, 200])
      test(`${width}: the last of ${count} rows of a virtual ${form} draws no line`, async () => {
        await withPage(width, form, count, async (page) => {
          const row = form === "table" && width > 480 ? "tbody tr[data-virtual-index]" : ".k2-virtual-item > .k2-row";
          await page.evaluate(() => {
            for (const scroller of document.querySelectorAll(".k2-scroll, .k2-table-scroll")) scroller.scrollTop = 1e6;
          });
          await settled(page);
          const lines = await page.locator(row).evaluateAll((rows) =>
            rows
              .filter((element) => element.getClientRects().length > 0)
              .map((element) => {
                const style = getComputedStyle(element.matches("tr") ? element.querySelector("td:last-child")! : element);
                return style.borderBottomWidth !== "0px" && style.borderBottomColor !== "rgba(0, 0, 0, 0)";
              }),
          );
          expect(lines.length).toBeGreaterThanOrEqual(3);
          expect(lines.at(-1)).toBe(false);
          expect(lines.slice(0, -1).every(Boolean)).toBe(true);
          if (form === "list") for (const sign of await signs(page)) expect(sign.off).toBeLessThanOrEqual(0.5);
        });
      });
}
