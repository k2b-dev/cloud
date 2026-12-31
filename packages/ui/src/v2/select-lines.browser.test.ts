import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
const { SelectLinesFixture } = await import("../../test/v2-select-lines.fixture");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

// the second text stands under the first where the columns leave no room, else beside it
for (const { form, first, height, alignment } of [
  { form: "under each other", first: 1300, height: 52, alignment: "top" },
  { form: "beside each other", first: 220, height: 40, alignment: "baseline" },
])
  test(`selectable rows with two texts ${form} are ${height} px high, cut nothing and centre the checkbox`, async () => {
    const markup = renderToString(() => createComponent(SelectLinesFixture, { first }));
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await page.setContent(
        `<!doctype html><html lang="en"><head><style>${css}</style><style>html,body{margin:0;height:100%}.frame{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div class="frame">${markup}</div></body></html>`,
      );
      await settled(page);
      const geometry = await page.locator("tbody tr:not([data-group])").evaluateAll((rows) =>
        rows.map((row) => {
          const box = row.getBoundingClientRect();
          const cell = row.querySelector("td:not([data-select])")!;
          const style = getComputedStyle(cell);
          const check = row.querySelector(".k2-mark")!.getBoundingClientRect();
          const lines = [...cell.querySelectorAll(".k2-cell-line")];
          return {
            height: box.height,
            alignment: style.verticalAlign,
            whitespace: style.whiteSpace,
            centred: Math.abs(check.y + check.height / 2 - box.y - box.height / 2),
            lines: lines.length,
            cut: lines.some((line) => {
              const text = line.getBoundingClientRect();
              return text.top < box.top || text.bottom > box.bottom || line.scrollHeight > line.clientHeight;
            }),
          };
        }),
      );
      expect(geometry).toHaveLength(2);
      for (const row of geometry) {
        expect(row.height).toBe(height);
        expect(row.alignment).toBe(alignment);
        expect(row.whitespace).toBe("normal");
        expect(row.centred).toBeLessThanOrEqual(1);
        expect(row.lines).toBe(2);
        expect(row.cut).toBe(false);
      }
      expect(await page.locator("tr[data-group]").evaluate((row) => row.getBoundingClientRect().height)).toBe(36);
    } finally {
      await page.close();
    }
  });
