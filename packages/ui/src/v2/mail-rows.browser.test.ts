import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-mail-rows.client";
import { measureV2Layout } from "./testing";

// Rows of three lines as the approved Mail mockup draws them (test/v2-mail-rows.client.tsx): an unread row led by a
// face keeps its dot in the gutter beside the face, on its first line; the marks of a row stand at its end between its
// second and third line, which give way before them; the open row has a stripe of the app's colour at its start.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-mail-rows.client.tsx", "dom"), launchBrowser()]);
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

for (const width of [1440, 1024, 390])
  test(`${width} px: the unread dot beside the face, the marks between lines two and three, a stripe on the open row`, async () => {
    await withPage(width, async (page) => {
      const rows = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2-list > .k2-row")].map((row) => {
          const box = (element: Element | null) => element?.getBoundingClientRect() ?? null;
          const own = row.getBoundingClientRect();
          const dot = getComputedStyle(row, "::before");
          const face = box(row.querySelector(".k2-row-lead .k2-av"))!;
          const l1 = box(row.querySelector(".k2-row-l1"))!;
          const l2 = box(row.querySelector(".k2-row-l2"))!;
          const l3 = box(row.querySelector(".k2-row-l3"))!;
          const marks = box(row.querySelector(".k2-row-marks"));
          const dotLeft = own.left + Number.parseFloat(dot.left);
          const dotMiddle = own.top + Number.parseFloat(dot.top) + Number.parseFloat(dot.height) / 2;
          return {
            dot:
              dot.content === "none" || dot.content === "normal"
                ? null
                : {
                    size: `${dot.width} ${dot.height}`,
                    beforeFace: dotLeft + Number.parseFloat(dot.width) <= face.left,
                    onLine1: dotMiddle >= l1.top && dotMiddle <= l1.bottom,
                  },
            marks: marks
              ? {
                  between: Math.abs((marks.top + marks.bottom) / 2 - (l2.top + l3.bottom) / 2) <= 4,
                  linesGiveWay: l2.right <= marks.left + 1 && l3.right <= marks.left + 1,
                }
              : null,
            stripe: getComputedStyle(row).boxShadow.includes("inset"),
          };
        }),
      );
      expect(rows).toEqual([
        { dot: null, marks: { between: true, linesGiveWay: true }, stripe: true },
        { dot: { size: "6px 6px", beforeFace: true, onLine1: true }, marks: { between: true, linesGiveWay: true }, stripe: false },
        { dot: { size: "6px 6px", beforeFace: true, onLine1: true }, marks: { between: true, linesGiveWay: true }, stripe: false },
        { dot: null, marks: null, stripe: false },
      ]);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);
