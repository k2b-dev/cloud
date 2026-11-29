import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-title-weight.client";
import { measureV2Layout } from "./testing";

// A row's title stands out by weight, never by size (test/v2-row-title-weight.client.tsx): `strong` is 500 as the
// My work mockup draws a task (XP #4711), an unread row's first two lines are 600, a plain title 400; all in the row's
// one size, at every width and in light and dark.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-title-weight.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, dark: boolean, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"${dark ? ' data-theme="dark"' : ""}><div id="root"></div></body></html>`,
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

const weights = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".k2-list > .k2-row")].map((row) => {
      const title = getComputedStyle(row.querySelector<HTMLElement>(".k2-row-title")!);
      const second = row.querySelector<HTMLElement>(".k2-row-l2");
      return { title: title.fontWeight, size: title.fontSize, second: second ? getComputedStyle(second).fontWeight : null };
    }),
  );

for (const width of [390, 1024, 1440])
  for (const dark of [false, true])
    test(`at ${width}${dark ? " in dark" : ""} a strong title is 500, an unread row's lines 600 (also when strong), a plain title 400, all one size`, async () => {
      await withPage(width, dark, async (page) => {
        const [strong, unread, plain, both] = await weights(page);
        expect(strong).toEqual({ title: "500", size: plain!.size, second: "400" });
        expect(unread).toEqual({ title: "600", size: plain!.size, second: "600" });
        expect(plain!.title).toBe("400");
        // unread wins over strong
        expect(both!.title).toBe("600");
        expect((await measureV2Layout(page)).problems).toEqual([]);
      });
    });
