import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-ids.client";
import { measureV2Layout } from "./testing";

// A record's identifiers without room (test/v2-record-ids.client.tsx: a long name and two identifiers in a 560 px
// detail): an identifier that is cut ends with "…" instead of cutting its words off, so the layout measure finds no cut
// line; the actions keep their place.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-record-ids.client.tsx", "dom"), launchBrowser()]);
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

for (const width of [1440, 1024])
  test(`${width} px: identifiers without room end with "…", and the head's actions keep their place`, async () => {
    await withPage(width, async (page) => {
      const found = await page.evaluate(() => {
        const texts = [...document.querySelectorAll<HTMLElement>(".k2-record-id-text")].map((text) => ({
          cut: text.scrollWidth > text.clientWidth + 1,
          ellipsis: getComputedStyle(text).textOverflow,
        }));
        const end = document.querySelector<HTMLElement>(".k2-pane[data-detail] [data-slot='head'] .k2-bar-end")!;
        const bar = end.closest<HTMLElement>(".k2-bar")!.getBoundingClientRect();
        return { texts, endInside: end.getBoundingClientRect().right <= bar.right + 1 };
      });
      // at least one identifier has no room for all its words here, and every cut one shows "…"
      expect(found.texts.some((text) => text.cut)).toBe(true);
      for (const text of found.texts) expect(text.ellipsis).toBe("ellipsis");
      expect(found.endInside).toBe(true);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);
