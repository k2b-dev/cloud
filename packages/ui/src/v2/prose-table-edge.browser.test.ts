import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-prose-table-edge.client";
import { measureV2Layout } from "./testing";

// A Markdown table in reading text (Prose markdown, test/v2-prose-table-edge.client.tsx) stands on the text's edges: the
// first cell's words start where the sentences start, and the last column ends where they can end at most.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// a page of Cloud carries v1's stylesheet beside v2 (`k2b-ui` and `k2-ui` on one body): its Markdown styles reach the
// table's wrapper, which Prose's renderer shares with v1
const v1 = readFileSync(resolve(import.meta.dir, "../../dist/styles.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-prose-table-edge.client.tsx", "dom"), launchBrowser()]);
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
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${v1}</style><style>${css}</style><style>${testCss}</style></head><body class="k2b-ui k2-ui"><div id="root"></div></body></html>`,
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

for (const width of [1440, 1024, 390])
  test(`${width} px: the table's words start and end on the edges of the sentences around it`, async () => {
    await withPage(width, async (page) => {
      const edges = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2-prose")].map((prose) => {
          const words = (element: Element) => {
            const range = document.createRange();
            range.selectNodeContents(element);
            return range.getBoundingClientRect();
          };
          const sentence = words(prose.querySelector("p")!);
          const firstCell = words(prose.querySelector("td")!);
          const head = words(prose.querySelector("th")!);
          const table = prose.querySelector("table")!.getBoundingClientRect();
          const style = getComputedStyle(prose);
          const textRight = prose.getBoundingClientRect().right - Number.parseFloat(style.paddingRight);
          return {
            start: Math.round(firstCell.left - sentence.left),
            head: Math.round(head.left - sentence.left),
            end: Math.round(table.right - textRight),
          };
        }),
      );
      expect(edges).toEqual([
        { start: 0, head: 0, end: 0 },
        { start: 0, head: 0, end: 0 },
      ]);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);
