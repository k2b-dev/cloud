import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
const { TableHeadLineFixture } = await import("../../test/v2-table-head-line.fixture");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 560, 390])
  for (const kind of ["status", "filter", "separate", "block", "inline", "list"] as const)
    for (const phone of [false, true])
      test(`${width}, ${kind}, phone=${phone}: the table head owns the block's one closing line`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        try {
          // At 560 px only the rule generated from the column widths applies. At 390 px only the shared CSS applies.
          const markup = renderToString(() => createComponent(TableHeadLineFixture, { kind, phone, sized: width === 560 }));
          await page.setContent(
            `<!doctype html><html lang="en"><head><style>${css}</style><style>html,body{margin:0;height:100%}.frame{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div class="frame">${markup}</div></body></html>`,
          );
          await settled(page);
          const lines = await page.evaluate(() => {
            const bars = [...document.querySelectorAll(".k2-pane .k2-bar, .k2-pane .k2-fbar")];
            const table = document.querySelector(".k2-table-scroll");
            const head = table?.querySelector("th");
            return {
              bars: bars.reduce((sum, bar) => sum + Number.parseFloat(getComputedStyle(bar).borderBottomWidth), 0),
              table: table ? getComputedStyle(table).display !== "none" : false,
              head: head ? [getComputedStyle(head).borderTopWidth, getComputedStyle(head).borderBottomWidth] : null,
            };
          });
          const tableShown = kind !== "list" && (!phone || width === 1440);
          expect(lines.table).toBe(tableShown);
          expect(lines.bars).toBe(tableShown && kind !== "separate" ? 0 : 1);
          if (tableShown) expect(lines.head).toEqual(["0px", "1px"]);
        } finally {
          await page.close();
        }
      });
