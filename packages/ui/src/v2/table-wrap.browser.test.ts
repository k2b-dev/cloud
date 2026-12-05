import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-wrap.client";

// `Table` column `wrap` breaks between words and is never cut (test/v2-table-wrap.client.tsx): a long note shows every
// word on as many lines as it needs, one word wider than the column breaks inside it and stays in the column, and the
// other cells stay on the first line. Before, the column stopped at three lines and cut the rest.
// `TABLE_WRAP_SHOTS=<dir>` keeps pictures at 1440 and 390, before (the three-line cut) and after.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
const shots = process.env.TABLE_WRAP_SHOTS;
// the rule before this change, with its selector, for the picture of before only
const cutAtThree =
  ".k2-ui .k2-table[data-sized] :is(td > .k2-cell-line, td > .k2-cell-lead > .k2-cell-lines > .k2-cell-line)[data-wrap] { overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow-wrap: anywhere; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-table-wrap.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (page: Page) => {
  await page.route("http://table-wrap.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    });
  });
  await page.goto("http://table-wrap.test/");
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__k2Mounted === true);
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
};

/** Each note as it stands: its lines, whether a word fitting the column broke, whether any text left its line, and
 * whether the amount beside it stands on its first line. */
const notes = (page: Page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>(".k2-table tbody tr"), (row) => {
      const line = row.querySelector<HTMLElement>(".k2-cell-line[data-wrap]")!;
      const box = line.getBoundingClientRect();
      const texts: Text[] = [];
      const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) texts.push(walk.currentNode as Text);
      const rects = texts.flatMap((text) => {
        const range = document.createRange();
        range.selectNodeContents(text);
        return Array.from(range.getClientRects()).filter((rect) => rect.width > 0);
      });
      // every word that fits on one line stays whole on one line
      const broken = texts.flatMap((text) =>
        Array.from(text.data.matchAll(/\S+/g)).flatMap((word) => {
          const range = document.createRange();
          range.setStart(text, word.index);
          range.setEnd(text, word.index + word[0].length);
          const parts = Array.from(range.getClientRects()).filter((rect) => rect.width > 0);
          const width = parts.reduce((sum, rect) => sum + rect.width, 0);
          return width < box.width && new Set(parts.map((rect) => Math.round(rect.top))).size > 1 ? [word[0]] : [];
        }),
      );
      const amount = row.querySelector<HTMLElement>("td:last-child .k2-cell-line")!.getBoundingClientRect();
      return {
        lines: new Set(rects.map((rect) => Math.round(rect.top))).size,
        broken,
        outside: rects.some((rect) => rect.left < box.left - 0.5 || rect.right > box.right + 0.5 || rect.bottom > box.bottom + 0.5),
        hidden: line.scrollHeight > line.clientHeight + 1,
        inRow: box.bottom <= row.getBoundingClientRect().bottom + 0.5,
        firstLine: Math.abs(amount.top - box.top) <= 1,
      };
    }),
  );

for (const width of [1440, 390])
  test(`${width} px: a column that wraps breaks between words and is never cut`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(3000);
    const errors = pageErrors(page);
    try {
      await open(page);
      const [long, word, short] = await notes(page);
      // the long note takes more than the three lines the column used to stop at, and every word shows
      expect(long!.lines).toBeGreaterThan(3);
      expect(long).toMatchObject({ broken: [], outside: false, hidden: false, inRow: true, firstLine: true });
      // one word wider than the column breaks inside it and stays in the column
      expect(word!.lines).toBeGreaterThan(1);
      expect(word).toMatchObject({ outside: false, hidden: false, inRow: true, firstLine: true });
      expect(short).toMatchObject({ lines: 1, broken: [], outside: false, hidden: false, inRow: true, firstLine: true });
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: join(shots, `table-wrap-after-light-${width}.png`) });
        await page.addStyleTag({ content: cutAtThree });
        await settled(page);
        await page.screenshot({ path: join(shots, `table-wrap-before-light-${width}.png`) });
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
