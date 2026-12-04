import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-figures-loading.client";
import { measureV2Layout } from "./testing";

// Figures on their way (Figures loading, test/v2-figures-loading.client.tsx), as Cells and Facts: a bar on each value
// and on the quiet line, the labels stay; a refresh keeps every room, so nothing moves; a value not there yet is a short
// bar of its line; assistive technology hears "Wird geladen…" at each value, and no number is a link meanwhile.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-figures-loading.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, fresh: boolean, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    if (fresh) await page.evaluate(() => (window.__k2FiguresFresh = true));
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Where every part of the figures stands, and what shows. */
const read = (page: Page) =>
  page.evaluate(() => {
    const box = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return [rect.x, rect.y, rect.width, rect.height].map((value) => Math.round(value * 2) / 2).join(" ");
    };
    const parts = [
      ".k2-figures",
      ".k2-figures-value",
      ".k2-figures-label",
      ".k2-figures-meta",
      ".k2-figures-trend",
      ".k2-sec",
      ".k2-figure",
      ".k2-figure > dt",
      ".k2-figure > dd",
    ];
    return {
      boxes: parts.flatMap((selector) => [...document.querySelectorAll(selector)].map((element) => `${selector} ${box(element)}`)),
      bars: [...document.querySelectorAll<HTMLElement>(".k2-skel")].map((bar) => ({
        part: bar.parentElement!.matches(".k2-figures-value")
          ? "main"
          : bar.parentElement!.matches(".k2-figures-meta")
            ? "meta"
            : bar.closest(".k2-figure")!.querySelector("dt")!.textContent,
        over: bar.hasAttribute("data-over"),
        width: Math.round(bar.getBoundingClientRect().width),
        height: Math.round(bar.getBoundingClientRect().height),
        line: Math.round(Number.parseFloat(getComputedStyle(bar).lineHeight)),
      })),
      labels: [...document.querySelectorAll<HTMLElement>(".k2-figures-label, .k2-figure > dt")].every((label) =>
        label.checkVisibility({ visibilityProperty: true }),
      ),
      hidden: [...document.querySelectorAll<HTMLElement>(".k2-figures-trend, .k2-figure-unit, .k2-figure-link")].map((part) =>
        part.checkVisibility({ visibilityProperty: true }),
      ),
      // a number's target is out of reach while it loads: it keeps its room unseen
      links: [...document.querySelectorAll<HTMLElement>(".k2-number-link")].filter((link) =>
        link.checkVisibility({ visibilityProperty: true }),
      ).length,
      said: [...document.querySelectorAll(":is(.k2-figures, .k2-figures-list) .k2-hidden-text")].map((words) => words.textContent),
      busy: [...document.querySelectorAll("[aria-busy='true']")].map((element) => element.className),
    };
  });

for (const width of [1440, 390])
  test(`${width} px: a refresh lays a bar on each value and the quiet line; labels stay and nothing moves`, async () => {
    await withPage(width, false, async (page) => {
      const before = await read(page);
      expect(before.bars).toEqual([]);
      expect(before.links).toBe(2);
      expect(before.hidden.every(Boolean)).toBe(true);
      await page.evaluate(() => window.__k2SetLoading!(true));
      await settled(page);
      const during = await read(page);
      expect(during.boxes).toEqual(before.boxes);
      expect(during.labels).toBe(true);
      // the history, the units and the quiet link keep their room unseen
      expect(during.hidden).toEqual(before.hidden.map(() => false));
      expect(during.links).toBe(0);
      expect(during.busy).toEqual(["k2-figures", "k2-figures-list", "k2-figures-list"]);
      expect(during.bars.map(({ part, over }) => `${part}${over ? " over" : ""}`)).toEqual([
        "main over",
        "meta over",
        "Apps online over",
        "Anfragen over",
        "Läufe over",
        "Präfixe over",
        "Router over",
      ]);
      // each bar is one line of its place high
      for (const bar of during.bars) expect(bar.height).toBe(bar.line);
      // "Wird geladen…" at each value, not at the quiet line
      expect(during.said).toHaveLength(6);
      expect(new Set(during.said).size).toBe(1);
      await page.evaluate(() => window.__k2SetLoading!(false));
      await settled(page);
      expect((await read(page)).boxes).toEqual(before.boxes);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);

for (const width of [1440, 390])
  test(`${width} px: values not there yet are short bars of their line`, async () => {
    await withPage(width, true, async (page) => {
      const found = await read(page);
      expect(found.labels).toBe(true);
      // the quiet line is there (its words keep their room); every value, linked or not, is a short bar
      expect(found.bars.map(({ part, over, width: barWidth }) => [part, over, over ? "held" : barWidth])).toEqual([
        ["main", false, 64],
        ["meta", true, "held"],
        ["Apps online", false, 48],
        ["Anfragen", false, 48],
        ["Läufe", false, 48],
        ["Präfixe", false, 48],
        ["Router", false, 48],
      ]);
      expect(found.links).toBe(0);
      for (const bar of found.bars) expect(bar.height).toBe(bar.line);
    });
  }, 20_000);
