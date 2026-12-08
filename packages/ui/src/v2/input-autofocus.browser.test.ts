import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/v2-autofocus.client";
import { bundleV2Entry } from "../../test/v2-bundle";

// `Input autofocus` (test/v2-autofocus.client.tsx): the server's markup carries the attribute (server-markup.test.ts),
// which the browser honours once per page. A field rendered anew in the browser, as an island renders after the server, takes the focus itself:
// without scrolling the page to it, and never away from where the person already put it.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 40px 0 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-autofocus.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 700 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    // a field outside the rendered page, where the person may have put the focus before it renders
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><input id="outside" aria-label="Vorher"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Where the focus is, and how far each scrolling box of the page is scrolled. */
const state = (page: Page) =>
  page.evaluate(() => ({
    focus: document.activeElement?.closest("[data-k2-part=Input]")
      ? "input"
      : (document.activeElement?.id ?? document.activeElement?.tagName),
    scrolled: [document.scrollingElement, ...document.querySelectorAll(".k2-scroll")].map((box) => Math.round(box?.scrollTop ?? 0)),
  }));

test("a field rendered anew takes the focus, also far down the page, without scrolling to it", async () => {
  await withPage(async (page) => {
    for (const place of ["top", "low"] as const) {
      await page.evaluate((where) => window.__k2Mount?.(where), place);
      await settled(page);
      const found = await state(page);
      expect(found.focus, place).toBe("input");
      expect(
        found.scrolled.every((top) => top === 0),
        `${place} ${found.scrolled}`,
      ).toBe(true);
    }
  });
});

test("a field rendered anew leaves the focus where the person already put it", async () => {
  await withPage(async (page) => {
    await page.focus("#outside");
    await page.evaluate(() => window.__k2Mount?.("top"));
    await settled(page);
    expect((await state(page)).focus).toBe("outside");
  });
});
