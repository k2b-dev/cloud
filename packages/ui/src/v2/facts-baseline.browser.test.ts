import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-facts-baseline.client";

// One baseline per row of `Facts` (test/v2-facts-baseline.client.tsx): the label and the first line of its value stand
// on one baseline, also where the value is a text action or a menu, alone, in an `Inline`, over a hint, after words of
// several lines or beside a face. Such a row keeps the distance of a row of words, except where a finger needs its
// 44 px beside the label. Before, the 28 px button stretched the line of 20 px and its words stood 4 px too low.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const fonts = [400, 500, 600]
  .map((weight) => {
    const file = resolve(import.meta.dir, `../../node_modules/@fontsource/onest/files/onest-latin-${weight}-normal.woff2`);
    return `@font-face{font-family:"Onest";font-weight:${weight};src:url(data:font/woff2;base64,${readFileSync(file).toString("base64")})}`;
  })
  .join("");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-facts-baseline.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, touch: boolean, run: (page: Page) => Promise<void>) => {
  const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: touch, hasTouch: touch });
  const page = await context.newPage();
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${fonts}${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await settled(page);
    expect(await page.evaluate(() => matchMedia("(any-pointer: coarse)").matches)).toBe(touch);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** Each row of a list: how far its first words stand from the label's baseline, and the row's height. */
const rows = (page: Page, list: string) =>
  page.locator(`${list} .k2-fact-pair`).evaluateAll((pairs) => {
    // an empty inline-block's bottom edge is its baseline: it shows the line's baseline without the font's metrics
    const baseline = (text: Element) => {
      const probe = document.createElement("span");
      probe.style.cssText = "display:inline-block;width:0;height:0;padding:0;margin:0;border:0;vertical-align:baseline";
      text.prepend(probe);
      const y = probe.getBoundingClientRect().top;
      probe.remove();
      return y;
    };
    return pairs.map((pair) => {
      const [dt, dd] = [pair.querySelector("dt")!, pair.querySelector("dd")!];
      const label = baseline(dt);
      const apart = [...dd.querySelectorAll("[data-line]")].map((words) => Math.abs(baseline(words) - label));
      const [first, last] = [dt.getBoundingClientRect(), dd.getBoundingClientRect()];
      return {
        name: dt.textContent!,
        apart: Math.round(Math.max(...apart) * 10) / 10,
        height: Math.round((Math.max(first.bottom, last.bottom) - first.top) * 10) / 10,
      };
    });
  });

/** The rows with one line of words, and the rows whose one line is a button or holds one. */
const words = ["Name", "Holz", "Termin"];
const actions = ["Kontakt", "Vorlage", "Modell", "Quelle"];

for (const [width, touch, list, side] of [
  [1440, false, "#plain", true],
  [1440, false, "#fixed", true],
  [390, false, "#plain", false],
  [390, false, "#fixed", true],
  [1180, true, "#plain", true],
  [390, true, "#plain", false],
  [390, true, "#fixed", true],
] as const)
  test(`${width} px, ${touch ? "touch" : "mouse"}, ${list}: a label and an action share a baseline, and the rows keep their distance`, async () => {
    await withPage(width, touch, async (page) => {
      const found = await rows(page, list);
      expect(found.length).toBe(10);
      if (side) expect(found.filter((row) => row.apart > 1)).toEqual([]);
      const height = (names: readonly string[]) => [...new Set(found.filter((row) => names.includes(row.name)).map((row) => row.height))];
      // side by side a row is 32 px, stacked its label adds a line of 20 px
      expect(height(words)).toEqual([side ? 32 : 52]);
      expect(height(actions)).toEqual([side && touch ? 44 : side ? 32 : 52]);
      // a hint starts below the surface of the button above it (1 px for the rounding of a baseline)
      const covered = await page.locator(`${list} .k2-fact-pair:has(small)`).evaluate((pair) => {
        const [button, hint] = [pair.querySelector(".k2-btn")!, pair.querySelector("small")!];
        return button.getBoundingClientRect().bottom - hint.getBoundingClientRect().top;
      });
      expect(covered).toBeLessThanOrEqual(1);
      if (!touch) return;
      // the area around a button is 44 px high and wide, and it takes the tap up to its edge (2 px for rounding), so no
      // area covers the next button
      const buttons = page.locator(`${list} .k2-fact-value .k2-btn`);
      const missed = await buttons.evaluateAll((all) =>
        all.flatMap((button) => {
          button.scrollIntoView({ block: "center", behavior: "instant" });
          const box = button.getBoundingClientRect();
          const middle = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
          const area = getComputedStyle(button, "::after");
          if (Number.parseFloat(area.height) < 44 || Number.parseFloat(area.width) < 44)
            return [`${button.textContent} ${area.width} × ${area.height}`];
          return [
            [0, -20],
            [0, 20],
            [-20, 0],
            [20, 0],
          ]
            .filter(([x, y]) => document.elementFromPoint(middle.x + x!, middle.y + y!)?.closest(".k2-btn") !== button)
            .map((point) => `${button.textContent} ${point}`);
        }),
      );
      expect(missed).toEqual([]);
    });
  }, 30_000);

test("the rows keep their heights while their values load", async () => {
  for (const [width, touch] of [
    [1440, false],
    [390, true],
  ] as const)
    await withPage(width, touch, async (page) => {
      const heights = async () => (await rows(page, "#plain")).map((row) => row.height);
      const before = await heights();
      await page.evaluate(() => window.__k2SetLoading!(true));
      await settled(page);
      expect(await page.locator("#plain .k2-skel").count()).toBeGreaterThan(0);
      expect(await heights()).toEqual(before);
    });
}, 30_000);
