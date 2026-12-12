import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-field-type.demo";

// Label-left rows of mixed controls (text, chips, a selection, a date) in a real engine with v2.css. The maintainer's
// finding of 30.11. on Mail's compose window: the recipients' field started further right than the subject's, and
// label, chip, placeholder and value each had their own size. In one group of rows every control starts on one edge,
// and every word in a control (value, placeholder, chip, chosen entry, date) stands in one type step; the names beside
// them keep their label type and one colour. Runs in Chromium and in WebKit (TEST_BROWSER=webkit).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [bundle, markup, browser] = await Promise.all([demoBundle("../v2-field-type"), serverMarkup("../v2-field-type"), launchBrowser()]);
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
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Where each control's box starts, and the type of each word in and beside the controls, as the browser sets them. */
const read = (page: Page) =>
  page.evaluate(() => {
    const type = (element: Element, pseudo?: string) => {
      const style = getComputedStyle(element, pseudo);
      return { size: style.fontSize, line: style.lineHeight, weight: style.fontWeight, color: style.color };
    };
    const rows = [...document.querySelectorAll('[data-k2-part="Setting"]')];
    const one = (row: Element, selector: string) => {
      const found = row.querySelector(selector);
      if (!found) throw new Error(`${row.querySelector(".k2-field-label")?.textContent}: no ${selector}`);
      return found;
    };
    const [sender, replyTo, to, cc, language, until] = rows as [Element, Element, Element, Element, Element, Element];
    const controls = rows.map((row) => one(row, ".k2-input"));
    return {
      lefts: controls.map((control) => Math.round(control.getBoundingClientRect().left * 10) / 10),
      labels: rows.map((row) => type(one(row, ".k2-field-label"))),
      values: {
        text: type(one(sender, "input")),
        chip: type(one(to, ".k2-chip")),
        select: type(one(language, ".k2-input-value")),
        date: type(one(until, "input")),
      },
      placeholders: {
        text: type(one(replyTo, "input"), "::placeholder"),
        tags: type(one(cc, "input"), "::placeholder"),
      },
    };
  });

for (const width of [1440, 390]) {
  test(`at ${width} px every control of label-left rows starts on one edge and speaks in one type step`, async () => {
    await withPage(width, async (page) => {
      const seen = await read(page);
      // one edge: text, chips, selection and date start where the first control starts
      expect(new Set(seen.lefts).size).toBe(1);
      // Phone values use 16 px against focus zoom; labels keep 13 px. Each role keeps one type step.
      const inside = [...Object.values(seen.values), ...Object.values(seen.placeholders)];
      expect(new Set(inside.map((each) => each.size))).toEqual(new Set([width < 1024 ? "16px" : "13px"]));
      expect(new Set(seen.labels.map((each) => each.size))).toEqual(new Set(["13px"]));
      // One line for all but the placeholder
      // (the browser gives a placeholder's own box the line `normal`; it stands on its input's line)
      expect(new Set([...seen.labels, ...Object.values(seen.values)].map((each) => each.line))).toEqual(new Set([seen.values.text.line]));
      // values and placeholders: one weight; a chip and a chosen entry read as typed text, in its colour
      expect(new Set(inside.map((each) => each.weight)).size).toBe(1);
      expect(new Set(Object.values(seen.values).map((each) => each.color)).size).toBe(1);
      // a placeholder differs only by its quiet colour, the same in every control
      expect(new Set(Object.values(seen.placeholders).map((each) => each.color)).size).toBe(1);
      expect(seen.placeholders.text.color).not.toBe(seen.values.text.color);
      // the names: one weight and one colour down the group
      expect(new Set(seen.labels.map((each) => `${each.weight} ${each.color}`)).size).toBe(1);
    });
  }, 30_000);
}
