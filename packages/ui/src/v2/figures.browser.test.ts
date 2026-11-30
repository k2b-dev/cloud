import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-figures.client";
import { measureV2Layout } from "./testing";

// The head of a page that answers with a number (Figures, test/v2-figures.client.tsx): a large main figure with its
// label and a quiet line under it, its history as bars of 56 px beside it with what they count between their first
// and last time, and up to three figures at the end with a line between them; on the phone the figures stand three
// across under it, without their quiet units, and the bars keep only their times.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-figures.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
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

/** The parts of one figures head: where they stand and how they look. */
const read = (page: Page, name: string) =>
  page.getByRole("region", { name }).evaluate((head) => {
    const box = (element: Element | null) => {
      const rect = element?.getBoundingClientRect();
      return rect ? { x: Math.round(rect.x), y: Math.round(rect.y), right: Math.round(rect.right), bottom: Math.round(rect.bottom) } : null;
    };
    const value = head.querySelector(".k2-figures-value")!;
    const figures = [...head.querySelectorAll<HTMLElement>(".k2-figure")];
    return {
      size: Number.parseFloat(getComputedStyle(value).fontSize),
      value: box(value),
      label: box(head.querySelector(".k2-figures-label")),
      trend: box(head.querySelector(".k2-spark")),
      bars: Math.round(head.querySelector(".k2-spark")?.getBoundingClientRect().height ?? 0),
      span: [...(head.querySelector(".k2-figures-span")?.children ?? [])]
        .filter((part) => (part as HTMLElement).checkVisibility())
        .map((part) => part.textContent),
      meta: box(head.querySelector(".k2-figures-meta")),
      figures: figures.map((figure) => ({
        box: box(figure),
        line: getComputedStyle(figure).borderInlineStartWidth,
        unit: (() => {
          const unit = figure.querySelector<HTMLElement>(".k2-figure-unit");
          return unit ? unit.checkVisibility() : null;
        })(),
        colour: getComputedStyle(figure.querySelector("dd > b")!).color,
      })),
      text: getComputedStyle(head).color,
    };
  });

for (const width of [1440, 1024, 390])
  test(`${width} px: a large figure with its label under it, its bars beside it, and the figures at the end or under it`, async () => {
    await withPage(width, async (page) => {
      const errors = await read(page, "Serverfehler");
      // the main figure is large, its label and the quiet line stand under it, on its edge
      expect(errors.size).toBeGreaterThanOrEqual(28);
      expect(errors.label!.x).toBe(errors.value!.x);
      expect(errors.label!.y).toBeGreaterThanOrEqual(errors.value!.bottom);
      // its history beside it: bars of 56 px ending with the words, what they count between the first and last time
      expect(errors.bars).toBe(56);
      expect(errors.trend!.x).toBeGreaterThan(errors.label!.right);
      expect(errors.span).toEqual(width === 390 ? ["Fr. 15:00", "jetzt"] : ["Fr. 15:00", "Serverfehler je Stunde", "jetzt"]);
      // three figures side by side with a line between them
      const tops = new Set(errors.figures.map((figure) => figure.box!.y));
      expect(tops.size).toBe(1);
      expect(errors.figures.map((figure) => figure.line)).toEqual(["0px", "1px", "1px"]);
      if (width === 1440) {
        // one row: the figures stand beside the main figure and its bars
        expect(errors.figures[0]!.box!.x).toBeGreaterThan(errors.trend!.right);
        expect(errors.figures[0]!.box!.y).toBeLessThan(errors.meta!.bottom);
        expect(errors.figures.map((figure) => figure.unit)).toEqual([true, true, true]);
      }
      if (width === 390) {
        // the figures under the main figure and its quiet line, without their quiet units
        expect(errors.figures[0]!.box!.y).toBeGreaterThanOrEqual(errors.meta!.bottom);
        expect(errors.figures.map((figure) => figure.unit)).toEqual([false, false, false]);
      }
      // a figure with a state takes its colour, a way to what it counts follows it
      const accounts = await read(page, "Konten");
      expect(accounts.figures[0]!.colour).not.toBe(accounts.text);
      expect(accounts.figures[1]!.colour).not.toBe(accounts.figures[0]!.colour);
      expect(await page.getByRole("link", { name: "prüfen" }).getAttribute("href")).toBe("#anfragen");
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);
