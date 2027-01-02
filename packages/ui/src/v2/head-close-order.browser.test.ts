import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-head-close-order.client";

// A head's own "…" stands right before its closing × (test/v2-head-close-order.client.tsx): in a record's head and in
// a head bar whose deeds fold, the "…" is the ×'s previous sibling, shows left of it on its line, and the Tab key
// reaches the "…" first. At 1440 px and on the phone. The server's order: head-close-order.render.test.tsx.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-head-close-order.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const head of ["record", "bar"] as const)
  for (const width of [1440, 390])
    test(`${width} px: a ${head === "record" ? "record's head" : "head bar"} reads "…", then ×`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      page.setDefaultTimeout(3000);
      const errors = pageErrors(page);
      try {
        await page.setContent(
          `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
        );
        await page.evaluate((head) => {
          window.__closeOrder = head;
        }, head);
        // a wide window with a record in 700 px: its deeds have no room beside the name's 280 px
        if (head === "record" && width === 1440) await page.addStyleTag({ content: "#root { right: 740px !important; }" });
        await page.addScriptTag({ content: client });
        await page.waitForFunction(() => window.__k2Mounted === true);
        await page.locator(".k2-bar-fold:not([hidden]) .k2-btn").first().waitFor({ state: "visible" });
        await settled(page);
        const found = await page.evaluate(() => {
          const close = document.querySelector<HTMLElement>("[data-slot='head'] [data-closes]")!;
          const fold = close.previousElementSibling;
          const more = fold?.querySelector<HTMLElement>(".k2-btn");
          const shown = [...document.querySelectorAll<HTMLElement>("[data-slot='head'] .k2-bar-fold:not([hidden]) .k2-btn")];
          const a = more?.getBoundingClientRect();
          const b = close.getBoundingClientRect();
          return {
            beforeClose: !!fold?.classList.contains("k2-bar-fold"),
            shown: shown.length,
            left: a ? Math.round(b.left - a.right) : undefined,
            line: a ? Math.abs(a.top + a.height / 2 - (b.top + b.height / 2)) < 2 : false,
          };
        });
        expect(found).toMatchObject({ beforeClose: true, shown: 1, line: true });
        expect(found.left).toBeGreaterThanOrEqual(0);
        expect(found.left).toBeLessThanOrEqual(12);
        // the Tab key reaches the "…" right before the ×
        await page.locator("[data-slot='head'] .k2-bar-fold .k2-btn").focus();
        await page.keyboard.press("Tab");
        expect(await page.evaluate(() => document.activeElement?.hasAttribute("data-closes"))).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });
