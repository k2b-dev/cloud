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
      expect(found).toHaveLength(4);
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

/** The rows of the calculation with signs: where each sign and amount stand, how the sign looks and what it says. */
const signs = (page: Page) =>
  page.evaluate(() => {
    const list = [...document.querySelectorAll<HTMLElement>(".k2-facts[data-total]")].find((each) => each.querySelector(".k2-fact-sign"))!;
    return [...list.querySelectorAll<HTMLElement>(".k2-fact-pair:not([data-total])")].map((pair) => {
      const dd = pair.querySelector("dd")!;
      const sign = dd.querySelector<HTMLElement>(".k2-fact-sign");
      const value = dd.querySelector<HTMLElement>(".k2-fact-value")!;
      const range = document.createRange();
      range.selectNodeContents(value);
      const amount = range.getBoundingClientRect();
      const glyph = sign?.querySelector("[aria-hidden]")?.getBoundingClientRect();
      return {
        label: pair.querySelector("dt")!.textContent,
        seen: sign?.querySelector("[aria-hidden]")?.textContent ?? null,
        heard: sign?.querySelector(".k2-hidden-text")?.textContent ?? null,
        left: glyph ? Math.round(getComputedStyle(dd).direction === "rtl" ? glyph.right : glyph.left) : null,
        // the column's start: the amount's cell after its padding, on the right where the page reads right to left
        start:
          getComputedStyle(dd).direction === "rtl"
            ? Math.round(dd.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(dd).paddingRight))
            : Math.round(dd.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(dd).paddingLeft)),
        // at the start of the line: left of the amount, or right of it where the page reads right to left
        before: glyph ? (getComputedStyle(dd).direction === "rtl" ? glyph.left >= amount.right : glyph.right <= amount.left) : null,
        // on the amount's first line, also where a long amount wraps
        line: glyph ? Math.round(Math.abs(glyph.bottom - range.getClientRects()[0]!.bottom)) : null,
        quiet: sign ? getComputedStyle(sign).color === getComputedStyle(pair.querySelector("dt")!).color : null,
        end: Math.round(amount.right),
      };
    });
  });

for (const width of [1440, 390])
  test(`${width} px: the signs of a calculation stand quiet at the start of its amounts, under each other`, async () => {
    await withPage(width, async (page) => {
      const rows = await signs(page);
      expect(rows.map((row) => [row.label, row.seen, row.heard])).toEqual([
        ["Rechnungsbetrag", null, null],
        ["Skonto 2 %", "−", "minus"],
        ["Gutschrift", "−", "minus"],
        ["Bankgebühr", "+", "plus"],
      ]);
      const signed = rows.filter((row) => row.seen !== null);
      // every sign at the start of the amounts' column, before its amount and on its line, in the labels' quiet ink
      for (const row of signed) expect(row).toEqual(expect.objectContaining({ left: row.start, before: true, line: 0, quiet: true }));
      // the amounts, with a sign or without, still end on one edge
      expect(new Set(rows.map((row) => row.end)).size).toBe(1);
      // a row without a sign keeps its place: nothing stands at the start of its amount
      expect(rows[0]?.left).toBeNull();
      expect((await measureV2Layout(page)).problems).toEqual([]);
      const shots = process.env.CLOUD_FACTS_SIGN_SHOTS;
      if (shots)
        await page.locator(".k2-sec", { hasText: "Zahlung zuordnen" }).screenshot({ path: `${shots}/facts-total-sign-${width}.png` });
    });
  }, 20_000);

test("a long signed amount that wraps on a narrow phone keeps its sign on its first line, and the signs follow right to left", async () => {
  await withPage(320, async (page) => {
    await page.evaluate(() => window.__k2TotalCredit?.("12.345.678.901,23 € aus der Rücklastschrift vom 14. Nov."));
    await settled(page);
    const rows = await signs(page);
    const credit = rows.find((row) => row.label === "Gutschrift")!;
    expect(credit).toEqual(expect.objectContaining({ seen: "−", left: credit.start, before: true, line: 0 }));
    // it does wrap here, and nothing runs out of the page
    expect(
      await page.evaluate(() => {
        const value = [...document.querySelectorAll(".k2-fact-value")].find((each) => each.textContent?.includes("Rücklastschrift"))!;
        const range = document.createRange();
        range.selectNodeContents(value);
        return (
          new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size > 1 &&
          document.documentElement.scrollWidth <= innerWidth
        );
      }),
    ).toBe(true);
  });
  await withPage(390, async (page) => {
    await page.evaluate(() => document.documentElement.setAttribute("dir", "rtl"));
    await settled(page);
    for (const row of (await signs(page)).filter((each) => each.seen !== null))
      expect(row).toEqual(expect.objectContaining({ left: row.start, before: true, line: 0, quiet: true }));
  });
}, 20_000);
