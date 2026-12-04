import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-field-foreign-grid.client";

// A Field stretched by a grid that is not a `Field.Row` (test/v2-field-foreign-grid.client.tsx): its neighbour has a
// hint, so the grid's row is taller than the field. The field keeps its parts at its top, so both controls share one
// top and the label stays 4 px above its control. (`Field.Row` lines its fields up itself: field-row.browser.test.ts.)
// Chromium and WebKit.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-field-foreign-grid.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("two fields in a plain grid, one with a hint: the controls share one top", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    const fields = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("[data-foreign-grid] > .k2-field")].map((field) => {
        const box = field.getBoundingClientRect();
        const label = field.querySelector(".k2-field-label")!.getBoundingClientRect();
        const control = field.querySelector(".k2-input")!.getBoundingClientRect();
        return { height: box.height, labelToControl: control.top - label.bottom, controlTop: control.top };
      }),
    );
    expect(fields).toHaveLength(2);
    const [hinted, plain] = fields;
    // the grid stretches the field without a hint to the row's height
    expect(plain!.height).toBe(hinted!.height);
    expect(plain!.controlTop).toBe(hinted!.controlTop);
    expect(hinted!.labelToControl).toBe(4);
    expect(plain!.labelToControl).toBe(4);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);
