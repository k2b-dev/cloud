import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-facts-fixed.client";
import { measureV2Layout } from "./testing";

// A record's facts in two sections with one label column (test/v2-facts-fixed.client.tsx): every value stands on one
// edge, 116 px after the labels' start (104 px on the phone), whatever the labels' length; a quote carries a quiet line
// at its start.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-facts-fixed.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

for (const [width, column] of [
  [1440, 116],
  [1024, 116],
  [390, 104],
] as const)
  test(`${width} px: the values of both sections stand on one edge, ${column} px after the labels`, async () => {
    await withPage(width, async (page) => {
      const found = await page.evaluate(() => {
        const labels = [...document.querySelectorAll<HTMLElement>(".k2-facts dt")].map((dt) => Math.round(dt.getBoundingClientRect().left));
        const values = [...document.querySelectorAll<HTMLElement>(".k2-facts dd")].map((dd) => Math.round(dd.getBoundingClientRect().left));
        const lines = [...document.querySelectorAll<HTMLElement>(".k2-fact-pair")].map((pair) => {
          const top = (part: Element) => {
            const range = document.createRange();
            range.selectNodeContents(part);
            const box = range.getClientRects()[0]!;
            return box.top + box.height / 2;
          };
          return Math.round(Math.abs(top(pair.querySelector("dt")!) - top(pair.querySelector(".k2-fact-value")!)));
        });
        const quote = getComputedStyle(document.querySelector(".k2-fact-value[data-quote]")!);
        return {
          labels: [...new Set(labels)],
          values: [...new Set(values)],
          apart: Math.max(...lines),
          quote: [quote.borderLeftWidth, quote.paddingLeft],
        };
      });
      expect(found.labels.length).toBe(1);
      expect(found.values.length).toBe(1);
      // a label and the first line of its value stand on one line, beside each other
      expect(found.apart).toBeLessThanOrEqual(1);
      // the label column and the gap of 8 px
      expect(found.values[0]! - found.labels[0]!).toBe(column + 8);
      expect(found.quote).toEqual(["2px", "10px"]);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);
