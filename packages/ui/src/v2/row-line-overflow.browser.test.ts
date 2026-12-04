import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-line-overflow.client";

// The second line of an ordinary row never leaves the row: a code without a break (RE-2026-000…) breaks inside where
// it must, a sentence still breaks only between its words.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-line-overflow.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [390, 1440])
  test(`${width}: the second line of a row stays inside the row`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(3000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="de"><head><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      );
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Mounted === true);
      await settled(page);
      const found = await page.locator(".k2-list[aria-label='Suchergebnisse'] > .k2-row").evaluateAll((rows) =>
        rows.map((row) => {
          const box = row.getBoundingClientRect();
          const inner = box.right - Number.parseFloat(getComputedStyle(row).paddingRight);
          const line = row.querySelector<HTMLElement>(".k2-row-l2")!;
          const text = line.firstChild as Text;
          // every word of the line, measured on its own: a word split across two lines has two boxes
          const split = [...text.data.matchAll(/\S+/g)].filter((word) => {
            const range = document.createRange();
            range.setStart(text, word.index);
            range.setEnd(text, word.index + word[0].length);
            return range.getClientRects().length > 1;
          }).length;
          return {
            inside: line.getBoundingClientRect().right <= inner + 0.5,
            overflow: line.scrollWidth - line.clientWidth,
            rowOverflow: row.scrollWidth - row.clientWidth,
            split,
          };
        }),
      );
      console.info("row line overflow", width, JSON.stringify(found));
      expect(found).toHaveLength(4);
      for (const row of found) {
        expect(row.inside).toBe(true);
        expect(row.overflow).toBe(0);
        expect(row.rowOverflow).toBe(0);
      }
      // the code is the only word that breaks inside; the sentence keeps every word whole
      expect(found.map((row) => row.split)).toEqual([1, 1, 1, 0]);
      // a virtual row keeps its slot: the code does not break there, its line stays one line and is cut with "…"
      const slots = await page.locator(".k2-virtual-item:not([data-group])").evaluateAll((items) =>
        items.map((item) => {
          const row = item.querySelector(".k2-row")!;
          const line = row.querySelector<HTMLElement>(".k2-row-l2")!;
          const style = getComputedStyle(line);
          return {
            slot: Math.round(item.getBoundingClientRect().height),
            row: Math.round(row.getBoundingClientRect().height),
            line: Math.round(line.getBoundingClientRect().height),
            cut: style.whiteSpace === "nowrap" && style.textOverflow === "ellipsis",
            inside: line.getBoundingClientRect().right <= row.getBoundingClientRect().right + 0.5,
          };
        }),
      );
      console.info("row line overflow virtual", width, JSON.stringify(slots));
      expect(slots).toHaveLength(2);
      for (const slot of slots) expect(slot).toEqual({ slot: 53, row: 53, line: 16, cut: true, inside: true });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
