import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-group-focus.client";

// A group head is the application's: drawn anew, it can bring other links, or the same ones in another order. The
// keyboard focus goes back to the link that had it, and to no other.

const css = shippedV2Sheet(resolve(import.meta.dir, "../.."));
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-table-group-focus.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const [form, width] of [
  ["table", 1440],
  ["phone rows", 390],
] as const)
  for (const [change, names, focused] of [
    ["another link stands in its place", ["Delete"], undefined],
    ["another link now stands before it", ["Delete", "Details"], "Details"],
  ] as const)
    test(`a group head drawn anew gives the focus back to the same link only, in the ${form}: ${change}`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 720 } });
      const errors = pageErrors(page);
      try {
        await page.setContent(`<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><style>${css}
          html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }
          </style></head><body class="k2-ui"><div id="root"></div></body></html>`);
        await page.addScriptTag({ content: client });
        await page.waitForFunction(() => window.__k2Mounted);
        await settled(page);
        const link = page.getByRole("link", { name: "Details" });
        await link.focus();
        const held = await link.elementHandle();
        await page.evaluate((next) => window.__headLinks!([...next]), names);
        await page.getByRole("link", { name: "Delete" }).waitFor();
        expect(await held!.evaluate((node) => node.isConnected)).toBe(false);
        expect(
          await page.evaluate(() => (document.activeElement === document.body ? undefined : document.activeElement!.textContent)),
        ).toBe(focused);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 15000);
