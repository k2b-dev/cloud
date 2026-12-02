import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-facts-total.client";
import { measureV2Layout } from "./testing";

// A calculation that ends in a sum (Facts total, test/v2-facts-total.client.tsx): the amounts end on one edge, and the
// sum stands strong under one unbroken line.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-facts-total.client.tsx", "dom"), launchBrowser()]);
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

/** What a person sees of each calculation, in px. */
const calculations = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".k2-facts[data-total]")].map((list) => {
      const textEnd = (element: Element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getBoundingClientRect().right;
      };
      const ends = [...list.querySelectorAll("dd")].map((dd) => Math.round(textEnd(dd.querySelector(".k2-fact-value")!)));
      const total = list.querySelector(".k2-fact-pair[data-total]")!;
      const [dt, dd] = [total.querySelector("dt")!, total.querySelector("dd")!];
      const [term, value] = [dt.getBoundingClientRect(), dd.getBoundingClientRect()];
      return {
        ends: new Set(ends).size,
        last: list.lastElementChild === total,
        lines: [...list.querySelectorAll("dt, dd")].filter((part) => getComputedStyle(part).borderTopWidth === "1px").length,
        // the line runs over both columns: one level, no gap between them
        broken: Math.round(Math.abs(term.right - value.left) + Math.abs(term.top - value.top)),
        weights: [...new Set([dt, dd].map((part) => `${getComputedStyle(part).fontSize} ${getComputedStyle(part).fontWeight}`))],
        inside: list.scrollWidth <= list.clientWidth && value.right <= innerWidth,
      };
    }),
  );

for (const width of [1440, 1024, 390])
  test(`${width} px: the amounts of a calculation end on one edge, and its sum stands strong under one line`, async () => {
    await withPage(width, async (page) => {
      const found = await calculations(page);
      expect(found).toHaveLength(3);
      for (const one of found) expect(one).toEqual({ ends: 1, last: true, lines: 2, broken: 0, weights: ["13px 600"], inside: true });
      const boxes = () =>
        page.evaluate(() =>
          [...document.querySelectorAll(".k2-facts dt, .k2-facts dd")].map((part) => {
            const box = part.getBoundingClientRect();
            return [box.x, box.y, box.width, box.height].map(Math.round).join(" ");
          }),
        );
      const loaded = await boxes();
      await page.evaluate(() => window.__k2TotalLoading?.(true));
      await settled(page);
      expect(await boxes()).toEqual(loaded);
      await page.evaluate(() => {
        window.__k2TotalLoading?.(false);
        window.__k2TotalSum?.("415,23 €");
      });
      await settled(page);
      expect(await page.locator(".k2-fact-pair[data-total]").first().textContent()).toBe("Brutto415,23 €");
      expect((await measureV2Layout(page)).problems).toEqual([]);
      // only the sum's rule is allowed: the same line over another pair is still a line inside one thing
      await page.evaluate(() => {
        for (const part of document.querySelectorAll<HTMLElement>(".k2-fact-pair:not([data-total]) > :is(dt, dd)"))
          part.style.borderTop = "1px solid var(--k2-line)";
      });
      expect((await measureV2Layout(page)).problems.some((problem) => problem.includes("separates parts of one thing"))).toBe(true);
      // and only the line above the sum: a line under it is reported too
      await page.evaluate(() => {
        for (const part of document.querySelectorAll<HTMLElement>(".k2-fact-pair:not([data-total]) > :is(dt, dd)"))
          part.style.borderTop = "";
        for (const part of document.querySelectorAll<HTMLElement>(".k2-fact-pair[data-total] > :is(dt, dd)")) {
          part.style.paddingBottom = "24px";
          part.style.borderBottom = "1px solid var(--k2-line)";
        }
      });
      await settled(page);
      const under = (await measureV2Layout(page)).problems.filter(
        (problem) => problem.startsWith("line inside") && problem.includes("border-bottom"),
      );
      expect(under.length).toBeGreaterThan(0);
    });
  }, 20_000);
