import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-title-wrap.client";

// A `Row` title wraps between words and is never cut (#5059 item 36, as a `Table` column with `wrap`, #5767): every
// word that fits the title's line stays whole on one line, beside a note, a time or an end, in rows of one and two
// lines; only a word wider than the whole line breaks inside it, and no text leaves the row. Its `overflow-wrap:
// anywhere` breaks a word only where it does not fit its line, as `break-word` would: the title's column is
// `minmax(0, 1fr)`, so the two lay it out alike (measured in both engines at these widths).
// `ROW_TITLE_SHOTS=<dir>` keeps pictures at each width.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
const shots = process.env.ROW_TITLE_SHOTS;

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-title-wrap.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (page: Page) => {
  await page.route("http://row-title-wrap.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    });
  });
  await page.goto("http://row-title-wrap.test/");
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__k2Mounted === true);
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
};

/** Each row's title: its words that fit its line but broke over two, its lines, and whether text left the row. */
const titles = (page: Page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>(".k2-list .k2-row"), (row) => {
      const title = row.querySelector<HTMLElement>(".k2-row-title")!;
      const box = title.getBoundingClientRect();
      const text = title.firstChild as Text;
      const rects = (() => {
        const range = document.createRange();
        range.selectNodeContents(title);
        return Array.from(range.getClientRects()).filter((rect) => rect.width > 0);
      })();
      const broken = Array.from(text.data.matchAll(/\S+/g)).flatMap((word) => {
        const range = document.createRange();
        range.setStart(text, word.index);
        range.setEnd(text, word.index + word[0].length);
        const parts = Array.from(range.getClientRects()).filter((rect) => rect.width > 0);
        const width = parts.reduce((sum, rect) => sum + rect.width, 0);
        return width < box.width && new Set(parts.map((rect) => Math.round(rect.top))).size > 1 ? [word[0]] : [];
      });
      const edge = row.getBoundingClientRect();
      return {
        lines: new Set(rects.map((rect) => Math.round(rect.top))).size,
        broken,
        outside: rects.some((rect) => rect.left < edge.left - 0.5 || rect.right > edge.right + 0.5 || rect.bottom > edge.bottom + 0.5),
      };
    }),
  );

for (const width of [1440, 768, 390, 320])
  test(`${width}: a row's title breaks only between words, and only a word wider than its line breaks inside`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(5000);
    const errors = pageErrors(page);
    try {
      await open(page);
      if (shots) await page.screenshot({ path: resolve(shots, `row-title-${width}.png`) });
      const found = await titles(page);
      // the three titles of words keep every word whole; the last one's word, wider than any line, breaks inside
      expect(found.map((row) => ({ broken: row.broken, outside: row.outside }))).toEqual([
        { broken: [], outside: false },
        { broken: [], outside: false },
        { broken: [], outside: false },
        { broken: [], outside: false },
      ]);
      expect(found[3]!.lines).toBeGreaterThan(1);
      // on the phone the long titles take more than one line: nothing is cut
      if (width <= 390) expect(found.slice(0, 3).every((row) => row.lines > 1)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
