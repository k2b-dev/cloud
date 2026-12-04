import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/v2-band-seam.client";
import { bundleV2Entry } from "../../test/v2-bundle";

// A split whose first pane ends in a band (test/v2-band-seam.client.tsx): on the phone the seam is the line between
// the panes, so the last band's own line gives way to it, as a last section's and row's do (#5519).
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-band-seam.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("390: a pane that ends in a band draws one line at its end, the seam's", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    const found = await page.evaluate(() => {
      const bands = [...document.querySelectorAll<HTMLElement>(".k2-split > .k2-pane:first-child .k2-band")];
      const seam = document.querySelector<HTMLElement>(".k2-split > .k2-pane:first-child + .k2-seam")!;
      const last = bands.at(-1)!.getBoundingClientRect();
      const line = seam.getBoundingClientRect();
      return {
        // the band before the last keeps its line; the last draws none
        bands: bands.map((band) => getComputedStyle(band).borderBottomWidth),
        // the seam is one line right under the last band
        seam: { height: line.height, under: Math.round(line.top - last.bottom) },
      };
    });
    expect(found).toEqual({ bands: ["1px", "0px"], seam: { height: 1, under: 0 } });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
