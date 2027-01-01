import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import { foldScript } from "./fold-prepaint";
import { heights, textEdge } from "./tokens";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
let browser: Browser;
let client: string;
let markup: string;
beforeAll(async () => {
  [browser, client, markup] = await Promise.all([launchBrowser(), demoBundle("../v2-row-multiline"), serverMarkup("../v2-row-multiline")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 1024, 390])
  test(`Row action keeps its column before and after mounting at ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = pageErrors(page);
    try {
      await page.route("http://row-multiline.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        return path === "/"
          ? route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><script>${foldScript}</script><style>${css}</style><style>body{margin:0}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
            })
          : route.fulfill({ path: resolve(dist, `.${path}`) });
      });
      await page.goto("http://row-multiline.test/");
      await page.evaluate(() => document.fonts.ready);
      await settled(page);
      const shape = () =>
        page.evaluate(() =>
          [...document.querySelectorAll(".k2-row")].map((row) => {
            const box = (selector: string) => {
              const rect = row.querySelector(selector)!.getBoundingClientRect();
              return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
            };
            return {
              row: row.getBoundingClientRect().height,
              hairline: Number.parseFloat(getComputedStyle(row).borderBottomWidth),
              lines: Number(row.getAttribute("data-lines")),
              action: box(".k2-row-end"),
              below: row.hasAttribute("data-deed-below"),
              time: row.hasAttribute("data-time") ? box(".k2-row-time") : null,
              marks: box(".k2-row-marks"),
              chips: row.querySelector(".k2-row-marks > .k2-chip") !== null,
              title: (() => {
                const title = row.querySelector(".k2-row-title")!;
                return title.scrollWidth - title.clientWidth;
              })(),
              text: [...row.querySelectorAll(".k2-row-l1, .k2-row-l2, .k2-row-l3")].map((part) => ({
                right: part.getBoundingClientRect().right,
                top: part.getBoundingClientRect().top,
                bottom: part.getBoundingClientRect().bottom,
              })),
            };
          }),
        );
      const sent = await shape();
      expect(sent).toHaveLength(8);
      // On the phone an amount and a worded button leave the name less than 160 px: there the button goes below the text.
      expect(sent.some((found) => found.below)).toBe(width === 390);
      for (const found of sent) {
        if (found.below) {
          expect(found.title).toBeLessThanOrEqual(0);
          for (const text of found.text) expect(found.action.top).toBeGreaterThanOrEqual(text.bottom);
          continue;
        }
        if (found.time) {
          expect(found.action.left).toBeGreaterThanOrEqual(found.time.right);
          expect(found.action.bottom).toBeGreaterThan(found.time.top);
          expect(found.action.top).toBeLessThan(found.time.bottom);
        }
        // The name is never cut; worded marks stand under the lines on the phone instead of taking its room.
        expect(found.title).toBeLessThanOrEqual(0);
        const under = found.chips && width < textEdge.phoneBelow;
        if (under) {
          for (const text of found.text) expect(found.marks.top).toBeGreaterThanOrEqual(text.bottom);
          expect(found.marks.right).toBeLessThanOrEqual(width);
        } else expect(found.action.left).toBeGreaterThanOrEqual(found.marks.right);
        for (const text of found.text) {
          expect(text.right).toBeLessThanOrEqual(found.action.left);
          if (text.top < found.marks.bottom && text.bottom > found.marks.top) expect(text.right).toBeLessThanOrEqual(found.marks.left);
        }
        // Compare the content shape: a following fixture adds the list's hairline to this row.
        const content = found.row - found.hairline;
        if (!under) expect(content).toBeLessThanOrEqual(74);
        if (found.lines === 2) {
          // Two lines with marks and an action keep the two-line height: the marks share line 2, and the text block and
          // the button share one centre (the lead's place per line count is the approved mockup's own rule).
          // the phone's rows are 60 px high
          expect(content).toBeLessThanOrEqual(width < textEdge.phoneBelow ? 60 : heights.row2);
          const line2 = found.text[1]!;
          const middle = (box: { top: number; bottom: number }) => (box.top + box.bottom) / 2;
          expect(Math.abs(middle(found.marks) - middle(line2))).toBeLessThanOrEqual(1);
          expect(Math.abs(middle(found.action) - (found.text[0]!.top + line2.bottom) / 2)).toBeLessThanOrEqual(1);
        }
      }
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__mounted === true);
      await settled(page);
      expect(await shape()).toEqual(sent);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
