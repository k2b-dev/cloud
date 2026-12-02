import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-prose-edges.client";

// Reading text in its places (test/v2-prose-edges.client.tsx): opening a pane under its head, its first words keep the
// air of the edge below the head's line (they stuck to it); in a dialog, a sheet on the phone, its words stand on the
// title's edge, with no second edge of its own.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-prose-edges.client.tsx", "dom"), launchBrowser()]);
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
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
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

for (const [width, edge] of [
  [1440, 20],
  [390, 16],
] as const)
  test(`${width} px: reading text keeps ${edge} px under a pane's head, and stands on a dialog's title edge`, async () => {
    await withPage(width, async (page) => {
      const found = await page.evaluate(() => {
        const pane = document.querySelector<HTMLElement>(".k2-pane")!;
        const head = pane.querySelector<HTMLElement>("[data-slot='head'] > .k2-bar")!.getBoundingClientRect();
        const first = pane.querySelector<HTMLElement>(".k2-prose > *")!.getBoundingClientRect();
        const dialog = document.querySelector<HTMLElement>(".k2-dialog")!;
        const title = dialog.querySelector<HTMLElement>(".k2-dialog-title, h2")!.getBoundingClientRect();
        const words = dialog.querySelector<HTMLElement>(".k2-prose > *")!.getBoundingClientRect();
        return { air: Math.round(first.top - head.bottom), titleLeft: Math.round(title.left), wordsLeft: Math.round(words.left) };
      });
      expect(found.air).toBe(edge);
      expect(found.wordsLeft).toBe(found.titleLeft);
    });
  });
