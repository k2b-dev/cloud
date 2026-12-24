import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-ghost-flush.client";

// A ghost or text button with words that starts a value (`Button flush`, `Popover flush`, `Menu flush`) stands with its words
// on the text edge of the value's column: "Hinzufügen" after a wrap under the picked chips, "Datei hinzufügen" alone, a
// picker in a line inside a line, a model menu as a fact's value (a small button) and a button directly in the pane's
// column begin where the text beside them begins (before, their box stood on the edge and their words 13 px inside
// it). The surface reaches 8 px past the words on both sides; after a chip on the same line it covers nothing of the
// chip, and no box cuts the surface or its 3 px focus ring, also not the outer one of two lines. Measured in
// test/v2-ghost-flush.client.tsx at 1440 and 390 px, in Chromium and WebKit, also right to left.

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

/** Where the words of each flush button stand against the text edge beside them, rounded to a tenth of a pixel. */
const measure = () => {
  const round = (value: number) => Math.round(value * 10) / 10;
  const textBox = (element: Element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getClientRects()[0]!;
  };
  /** The boxes up to the page that cut the button's surface with its focus ring of 3 px, by a clip path or an overflow. */
  const cuts = (button: HTMLElement) => {
    const box = button.getBoundingClientRect();
    const ring = { left: box.left - 3, right: box.right + 3, top: box.top - 3, bottom: box.bottom + 3 };
    const found: string[] = [];
    for (let parent = button.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      const outer = parent.getBoundingClientRect();
      const name = parent.classList[0] ?? parent.id ?? parent.tagName.toLowerCase();
      const inset = /^inset\(([^)]*)\)/.exec(style.clipPath)?.[1];
      if (inset) {
        const [top = 0, right = top, bottom = top, left = right] = [...inset.matchAll(/(-?[\d.]+)px/g)].map((match) => Number(match[1]));
        if (ring.left < outer.left + left - 0.5) found.push(`left by ${name}`);
        if (ring.right > outer.right - right + 0.5) found.push(`right by ${name}`);
      }
      if (style.overflowX !== "visible") {
        if (ring.left < outer.left + parent.clientLeft - 0.5) found.push(`left by ${name}`);
        if (ring.right > outer.left + parent.clientLeft + parent.clientWidth + 0.5) found.push(`right by ${name}`);
      }
    }
    return found;
  };
  const parts = (button: HTMLElement) => {
    const box = button.getBoundingClientRect();
    const first = button.firstElementChild!.getBoundingClientRect();
    const last = button.lastElementChild!.getBoundingClientRect();
    // the surface takes the pointer where it reaches past the edge, and no box cuts it or its ring
    const middle = box.top + box.height / 2;
    const reached =
      document.elementFromPoint(box.left + 2, middle)?.closest(".k2-btn") === button &&
      document.elementFromPoint(box.right - 2, middle)?.closest(".k2-btn") === button &&
      cuts(button).length === 0;
    return { box, first, last, reached };
  };
  const flush = (scope: string) => parts(document.querySelector<HTMLElement>(`${scope} .k2-btn[data-flush]`)!);
  /** Words, surface before and after them, and whether nothing cuts it, from the start side. */
  const ltr = (button: ReturnType<typeof parts>, edge: number) => ({
    words: round(button.first.left - edge),
    before: round(button.first.left - button.box.left),
    after: round(button.box.right - button.last.right),
    reached: button.reached,
  });
  const rtl = (button: ReturnType<typeof parts>, edge: number) => ({
    words: round(edge - button.first.right),
    before: round(button.box.right - button.first.right),
    after: round(button.last.left - button.box.left),
    reached: button.reached,
  });
  const edge = textBox(document.querySelector("#column > .k2-text")!).left;
  const wrapped = flush("#wrapped");
  const wrappedChip = document.querySelector("#wrapped .k2-chip")!.getBoundingClientRect();
  const beside = flush("#beside");
  const besideChip = document.querySelector("#beside .k2-chip")!.getBoundingClientRect();
  const rtlEdge = textBox(document.querySelector("#rtl > .k2-text")!).right;
  const factsEdge = textBox(document.querySelector("#facts .k2-fact-value")!).left;
  const columnEdge = textBox(document.querySelector(".k2-scroll > .k2-text")!).left;
  return {
    wrapped: { ownLine: wrapped.box.top >= wrappedChip.bottom, ...ltr(wrapped, edge) },
    beside: {
      sameLine: beside.box.top < besideChip.bottom,
      gap: round(beside.first.left - besideChip.right),
      covers: round(besideChip.right - beside.box.left),
      reached: beside.reached,
    },
    text: ltr(flush("#text"), edge),
    alone: ltr(flush("#alone"), edge),
    nested: ltr(flush("#nested"), edge),
    facts: ltr(flush("#facts"), factsEdge),
    textFacts: ltr(flush('#facts .k2-fact-pair:has([data-variant="text"])'), factsEdge),
    column: ltr(parts(document.querySelector<HTMLElement>(".k2-scroll > .k2-btn[data-flush]")!), columnEdge),
    textColumn: ltr(parts(document.querySelector<HTMLElement>('.k2-scroll > .k2-btn[data-variant="text"]')!), columnEdge),
    rtlText: rtl(flush("#rtl-text"), rtlEdge),
    rtlAlone: rtl(flush("#rtl-alone"), rtlEdge),
    rtlNested: rtl(flush("#rtl-nested"), rtlEdge),
  };
};

const onEdge = { words: 0, before: 8, after: 8, reached: true };

for (const width of [1440, 390])
  test(`${width} px: a ghost or text button that starts a value has its words on the text edge and its surface 8 px past them`, async () => {
    const phone = width < 1024;
    const context = await browser.newContext({ viewport: { width, height: 1000 }, isMobile: phone, hasTouch: phone });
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
        wrapped: { ownLine: true, ...onEdge },
        beside: { sameLine: true, gap: 8, covers: 0, reached: true },
        text: onEdge,
        alone: onEdge,
        nested: onEdge,
        facts: onEdge,
        textFacts: onEdge,
        column: onEdge,
        textColumn: onEdge,
        rtlText: onEdge,
        rtlAlone: onEdge,
        rtlNested: onEdge,
      });
      const clipped = await page
        .locator(".shipping .k2-btn-label[data-reserve] > :not([aria-hidden], .k2-hidden-text)")
        .evaluateAll((labels) => labels.map((label) => label.scrollWidth - label.clientWidth));
      expect(clipped).toEqual([0, 0, 0]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
