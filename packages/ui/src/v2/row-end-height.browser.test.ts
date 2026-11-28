import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-end-height.client";

// A row of two or three lines keeps its height with an end (test/v2-row-end-height.client.tsx): the 28 px button of
// the "…", with or without a time, shown on hover or always, stands in the row's lines and reaches into the lines
// around it instead of growing the row. Mail's hover "…" is the only way to the row's menu by
// keyboard in Safari, which has no Shift+F10.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-end-height.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const cases = ["none", "dots", "time and dots", "dots on hover"];

for (const width of [1440, 390])
  test(`${width} px: a row of two or three lines is as high with an end as without one`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(2000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      );
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Mounted === true);
      await settled(page);
      // the pointer over each row once, so a "…" shown on hover counts as well
      const heights: number[] = [];
      for (const row of await page.locator(".k2-list > .k2-row").all()) {
        await row.hover();
        await settled(page);
        heights.push(await row.evaluate((element) => Math.round(element.getBoundingClientRect().height)));
      }
      // the last row of a list draws no line, so the list ends with a row of its own that is not compared
      const [two, three] = [heights.slice(0, 4), heights.slice(4, 8)];
      const plain = { two: two[0]!, three: three[0]! };
      for (const [lines, list] of [
        ["two", two],
        ["three", three],
      ] as const)
        for (const [index, height] of list.entries()) expect([lines, cases[index], height]).toEqual([lines, cases[index], plain[lines]]);
      // 72 px and the row's line of 1 px
      expect(plain.three).toBe(73);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
