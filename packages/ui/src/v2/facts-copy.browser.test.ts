import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-facts-copy.client";

// The copy button beside a value (Facts). A page without https has no clipboard and a browser may refuse it: a press
// then says "Not copied", in the page's toaster or in one of its own, also from inside a dialog, and it is in sight
// there. A copy that works shows nothing, and a screen reader hears it.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-facts-copy.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const clipboards = {
  missing: "undefined",
  refusing: `{ writeText: () => Promise.reject(new DOMException("denied", "NotAllowedError")) }`,
  working: "{ writeText: (text) => ((window.__copied = text), Promise.resolve()) }",
};

for (const [width, locale, words, copy, copied] of [
  [1440, "de", "Nicht kopiert", "Kopieren", "Kopiert"],
  [390, "en", "Not copied", "Copy", "Copied"],
] as const)
  for (const toaster of [true, false])
    for (const clipboard of ["missing", "refusing", "working"] as const)
      test(`${width} px, ${toaster ? "with" : "without"} a page toaster, a ${clipboard} clipboard`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        page.setDefaultTimeout(5000);
        const errors = pageErrors(page);
        try {
          await page.setContent(
            `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
          );
          await page.evaluate(
            `window.__k2Page = ${JSON.stringify({ locale, toaster })}; Object.defineProperty(navigator, "clipboard", { value: ${clipboards[clipboard]} });`,
          );
          await page.addScriptTag({ content: client });
          await page.waitForFunction(() => window.__k2Mounted === true);
          await settled(page);
          /** The words, and whether they are what a person sees where they stand. */
          const said = async () => {
            const toast = page.getByText(words, { exact: true }).first();
            await toast.waitFor();
            await settled(page);
            expect(
              await toast.evaluate((element) => {
                const box = element.getBoundingClientRect();
                const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
                return !!top && (element === top || element.contains(top) || top.contains(element));
              }),
            ).toBe(true);
          };
          await page.getByRole("button", { name: `${copy}: IBAN` }).press("Enter");
          if (clipboard === "working") {
            await page.waitForFunction(() => Reflect.get(window, "__copied") === "DE00 0000");
            await page.locator('[role="status"]').getByText(`${copied}: IBAN`).waitFor({ state: "attached" });
            expect(await page.getByText(words).count()).toBe(0);
          } else await said();
          await page.getByRole("button", { name: "Mehr" }).click();
          await page
            .getByRole("dialog")
            .getByRole("button", { name: `${copy}: BIC` })
            .press("Enter");
          if (clipboard === "working") {
            await page.waitForFunction(() => Reflect.get(window, "__copied") === "XXXXDEXX");
            await page.locator('[role="status"]').getByText(`${copied}: BIC`).waitFor({ state: "attached" });
            expect(await page.getByText(words).count()).toBe(0);
          } else await said();
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      });
