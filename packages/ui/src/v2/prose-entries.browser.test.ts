import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-prose-entries.client";

// Reading text inside entries (test/v2-prose-entries.client.tsx): in a Canvas it starts where the drawing starts, in a
// row's line where the row's title starts, with no edge of its own; as a part of the column it keeps the column's edge.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-prose-entries.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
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
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

for (const [width, edge] of [
  [1440, 20],
  [390, 16],
] as const)
  test(`${width} px: reading text in an entry takes no edge of its own, in the column it keeps ${edge} px`, async () => {
    await withPage(width, async (page) => {
      const found = await page.evaluate(() => {
        const left = (element: Element | null) => Math.round(element!.getBoundingClientRect().left);
        const canvas = document.querySelector(".k2-canvas")!;
        const row = document.querySelector(".k2-list > .k2-row")!;
        const pane = document.querySelector(".k2-pane > .k2-scroll")!;
        return {
          inCanvas: left(canvas.querySelector(".k2-prose > *")) - left(canvas),
          inRow: left(row.querySelector(".k2-prose > *")) - left(row.querySelector(".k2-row-title")),
          inColumn: left(pane.querySelector(":scope > .k2-prose > *")) - left(pane),
        };
      });
      expect(found).toEqual({ inCanvas: 0, inRow: 0, inColumn: edge });
    });
  });
