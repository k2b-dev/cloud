import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-last-line.client";
import { measureV2Layout } from "./testing";

// The last thing of a column draws no line under it (test/v2-last-line.client.tsx): a section, a band or a row at
// the end of a pane ends the pane, on a wide screen as on the phone; a section with something after it keeps the line
// that parts the two.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-last-line.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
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
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

for (const width of [1440, 1024, 390])
  test(`${width} px: the last section, band or row of a column draws no line; the section before it keeps its line`, async () => {
    await withPage(width, async (page) => {
      const found = await page.evaluate(() =>
        Object.fromEntries(
          [...document.querySelectorAll<HTMLElement>(".k2-pane")].map((pane) => {
            const parts = [...pane.querySelectorAll<HTMLElement>(":scope > .k2-scroll > *")];
            const under = (element: HTMLElement | undefined) => (element ? getComputedStyle(element).borderBottomWidth : "missing");
            return [pane.getAttribute("aria-label"), { first: under(parts[0]), last: under(parts.at(-1)) }];
          }),
        ),
      );
      expect(found).toEqual({
        Abschnitte: { first: "1px", last: "0px" },
        Bänder: { first: "1px", last: "0px" },
        Zeilen: { first: "1px", last: "0px" },
      });
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);
