import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-ghost-flush.client";

// A ghost button with words that starts a value (`Button flush`, `Popover flush`) stands with its words on the text
// edge of the value's column: "Hinzufügen" after a wrap under the picked chips and "Datei hinzufügen" alone begin
// where the value's text begins (before, their box stood on the edge and their words 13 px inside it). The surface
// reaches 8 px past the words on both sides; after a chip on the same line it covers nothing of the chip, and the line
// does not cut it. Measured in test/v2-ghost-flush.client.tsx at 1440 and 390 px, in Chromium and WebKit, also right
// to left.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-ghost-flush.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** Where the words of each flush button stand against the text edge of its column, rounded to a tenth of a pixel. */
const measure = () => {
  const round = (value: number) => Math.round(value * 10) / 10;
  const textBox = (element: Element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getClientRects()[0]!;
  };
  const flush = (scope: string) => document.querySelector<HTMLElement>(`#${scope} .k2-btn[data-flush]`)!;
  const parts = (button: HTMLElement) => {
    const box = button.getBoundingClientRect();
    const first = button.firstElementChild!.getBoundingClientRect();
    const last = button.lastElementChild!.getBoundingClientRect();
    // the surface takes the pointer where it reaches past the edge: no box cuts it there
    const reached = document.elementFromPoint(box.left + 2, box.top + box.height / 2)?.closest(".k2-btn") === button;
    const reachedEnd = document.elementFromPoint(box.right - 2, box.top + box.height / 2)?.closest(".k2-btn") === button;
    return { box, first, last, reached, reachedEnd };
  };
  const edge = textBox(document.querySelector("#column > .k2-text")!).left;
  const wrapped = parts(flush("wrapped"));
  const wrappedChip = document.querySelector("#wrapped .k2-chip")!.getBoundingClientRect();
  const beside = parts(flush("beside"));
  const besideChip = document.querySelector("#beside .k2-chip")!.getBoundingClientRect();
  const alone = parts(flush("alone"));
  const rtlEdge = textBox(document.querySelector("#rtl > .k2-text")!).right;
  const rtl = parts(flush("rtl"));
  return {
    wrapped: {
      // it stands on the line under the chips
      ownLine: wrapped.box.top >= wrappedChip.bottom,
      words: round(wrapped.first.left - edge),
      before: round(wrapped.first.left - wrapped.box.left),
      after: round(wrapped.box.right - wrapped.last.right),
      reached: wrapped.reached && wrapped.reachedEnd,
    },
    beside: {
      sameLine: beside.box.top < besideChip.bottom,
      gap: round(beside.first.left - besideChip.right),
      covers: round(besideChip.right - beside.box.left),
      reached: beside.reached && beside.reachedEnd,
    },
    alone: {
      words: round(alone.first.left - edge),
      before: round(alone.first.left - alone.box.left),
      after: round(alone.box.right - alone.last.right),
      reached: alone.reached && alone.reachedEnd,
    },
    rtl: {
      words: round(rtlEdge - rtl.first.right),
      before: round(rtl.box.right - rtl.first.right),
      reached: rtl.reached && rtl.reachedEnd,
    },
  };
};

for (const width of [1440, 390])
  test(`${width} px: a ghost button that starts a value has its words on the text edge and its surface 8 px past them`, async () => {
    const phone = width < 768;
    const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
    const page = await context.newPage();
    page.setDefaultTimeout(2000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      );
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Mounted === true);
      await settled(page);
      expect(await page.evaluate(measure)).toEqual({
        wrapped: { ownLine: true, words: 0, before: 8, after: 8, reached: true },
        beside: { sameLine: true, gap: 8, covers: 0, reached: true },
        alone: { words: 0, before: 8, after: 8, reached: true },
        rtl: { words: 0, before: 8, reached: true },
      });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
