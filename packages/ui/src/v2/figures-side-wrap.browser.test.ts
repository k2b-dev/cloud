import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-figures-side-wrap.client";
import { measureV2Layout } from "./testing";

// Side figures in phone columns (#5551, test/v2-figures-side-wrap.client.tsx): a value too long for its third of the
// row breaks between its words, a state's dot stays before the first word, and the unit or the quiet way goes under
// it; nothing leaves its column at 320 and 390 px. In a wide pane each value keeps its one line.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-figures-side-wrap.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [320, 390, 1440])
  test(`${width} px: each side figure stays in its column, its state's dot before its first word`, async () => {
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
      const figures = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2-figure")].map((figure) => {
          const own = figure.getBoundingClientRect();
          const style = getComputedStyle(figure);
          const start = own.left + Number.parseFloat(style.paddingLeft);
          const end = own.right - Number.parseFloat(style.paddingRight);
          const value = figure.querySelector<HTMLElement>("dd > b")!;
          // every line of the figure's words, measured on its text nodes themselves (not on the boxes around them)
          const words: DOMRect[] = [];
          const walker = document.createTreeWalker(figure, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const range = document.createRange();
            range.selectNodeContents(node);
            words.push(...[...range.getClientRects()].filter((rect) => rect.width > 0));
          }
          const lines = (element: HTMLElement) => {
            const of = document.createRange();
            of.selectNodeContents(element);
            return new Set([...of.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top))).size;
          };
          // the first word of the value: its box, and where the dot stands
          // its first text node, also inside the place that holds the value (HeldValue)
          const text = document.createTreeWalker(value, NodeFilter.SHOW_TEXT).nextNode()!;
          const first = document.createRange();
          first.setStart(text, 0);
          first.setEnd(
            text,
            (text.textContent ?? "").indexOf(" ") > 0 ? (text.textContent ?? "").indexOf(" ") : (text.textContent ?? "").length,
          );
          const word = first.getBoundingClientRect();
          const dot = getComputedStyle(value, "::before");
          const box = value.getBoundingClientRect();
          return {
            label: figure.querySelector("dt")!.textContent,
            // the lines that leave the column, as [left, right] against the column's [start, end]
            outside: words
              .filter((rect) => rect.left < start - 0.5 || rect.right > end + 0.5)
              .map((rect) => [Math.round(rect.left), Math.round(rect.right), Math.round(start), Math.round(end)]),
            lines: lines(value),
            dot:
              dot.content === "none"
                ? null
                : {
                    // the dot's room ends where the first word starts, and the dot stands in the first word's line
                    room: Math.round(word.left - box.left),
                    middle: Math.round(box.top + Number.parseFloat(dot.top) + 4 - (word.top + word.height / 2)),
                  },
          };
        }),
      );
      const phone = width < 1024;
      expect(figures.map((figure) => figure.label)).toEqual(["Anfragen", "Abgleich", "Läufe"]);
      for (const figure of figures) expect({ [figure.label ?? ""]: figure.outside }).toEqual({ [figure.label ?? ""]: [] });
      // the long value breaks between its words where its column is too narrow; in a wide pane every value is one line
      if (!phone) for (const figure of figures) expect(figure.lines).toBe(1);
      for (const figure of figures.filter((each) => each.dot)) {
        expect(figure.dot!.room).toBe(14);
        expect(Math.abs(figure.dot!.middle)).toBeLessThanOrEqual(1);
      }
      expect((await measureV2Layout(page)).problems).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 20_000);
