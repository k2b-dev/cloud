import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-figures-align.client";
import { measureV2Layout } from "./testing";

// Figures line up only where they stand in a column (test/v2-figures-align.client.tsx): a table's column at the end
// keeps tabular figures, while its text columns (a number, an article code, a date) and the counts in the sidebar, the
// tabs and a section head read in Onest's proportional figures, where a tabular "1" leaves a gap ("K7M HGT 1 1 8").
// A sidebar count that changes live keeps the room of two figures, so the dot beside it never moves.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const fonts = ([400, 500, 600] as const)
  .map((weight) => {
    const file = resolve(import.meta.dir, `../../node_modules/@fontsource/onest/files/onest-latin-${weight}-normal.woff2`);
    return `@font-face{font-family:"Onest";font-weight:${weight};src:url(data:font/woff2;base64,${readFileSync(file).toString("base64")})}`;
  })
  .join("");

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-figures-align.client.tsx", "dom"), launchBrowser()]);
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
      `<!doctype html><html lang="de"><head><style>${fonts}${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const figures = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((elements) => [...new Set(elements.map((element) => getComputedStyle(element).fontVariantNumeric))]);

test("1440 px: a table's text columns and every standalone count read in proportional figures, its amounts line up", async () => {
  await withPage(1440, async (page) => {
    // the font is loaded, so the figures below are Onest's own and not a fallback's
    expect(await page.evaluate(() => document.fonts.check('13px "Onest"'))).toBe(true);
    const cells = await page.locator(".k2-table tbody tr").first().locator("td").allTextContents();
    expect(cells).toEqual(["R-2611-0118", "K7M HGT 118", "03.11.", "11", "1.118,10 €"]);
    expect(await figures(page, ".k2-table tbody td:not([data-align='end'])")).toEqual(["normal"]);
    expect(await figures(page, ".k2-table tbody td[data-align='end']")).toEqual(["tabular-nums"]);
    for (const count of [".k2-ni-count", ".k2-tab-count", ".k2-sh-count"]) expect(await figures(page, count)).toEqual(["normal"]);

    // the figures really are drawn proportionally: "118" in the article code is narrower than three tabular figures
    const widths = await page.evaluate(() => {
      const article = document.querySelector(".k2-table tbody td:nth-child(2)")!;
      const text = article.textContent;
      const probe = (variant: string) => {
        const span = document.createElement("span");
        span.textContent = "118";
        span.style.fontVariantNumeric = variant;
        article.append(span);
        const width = span.getBoundingClientRect().width;
        span.remove();
        return width;
      };
      return { text, proportional: probe("normal"), tabular: probe("tabular-nums") };
    });
    expect(widths.text).toBe("K7M HGT 118");
    expect(widths.proportional).toBeLessThan(widths.tabular);
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
});

test("1440 px: a sidebar count that changes live keeps its room, so the dot beside it and the name never move", async () => {
  await withPage(1440, async (page) => {
    const entry = page.locator('.k2-ni[href="#wartet"]');
    const place = () =>
      entry.evaluate((item) => {
        const box = (selector: string) => item.querySelector(selector)!.getBoundingClientRect();
        return { dot: box(".k2-dot").left, name: box(".k2-ni-name").width, count: [box(".k2-ni-count").left, box(".k2-ni-count").right] };
      });
    const first = await place();
    const seen = [];
    for (const count of [2, 9, 10, 11, 12, 47, 99]) {
      await page.evaluate((next) => window.__k2SetCount?.(next), count);
      await settled(page);
      expect(await entry.locator(".k2-ni-count").textContent()).toBe(String(count));
      seen.push(await place());
    }
    expect(seen).toEqual(seen.map(() => first));
  });
});
