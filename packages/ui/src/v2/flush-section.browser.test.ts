import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-flush-section.client";
import { measureV2Layout } from "./testing";
import { textEdge } from "./tokens";

// A flush List directly in a Section: its rows stood at the border of the pane, 20 px beside the title above them,
// because the section gives its children no padding and the list had no edge of its own. They start and end where the
// words of the section do; in a column with its own padding they keep that column's edge.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-flush-section.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  for (const dir of ["ltr", "rtl"] as const)
    test(`at ${width} px ${dir} the rows of a flush List in a Section stand in line with its title and its words`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(2000);
      const errors = pageErrors(page);
      try {
        await page.setContent(
          `<!doctype html><html lang="en" dir="${dir}"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
        );
        await page.addScriptTag({ content: client });
        await page.waitForFunction(() => window.__k2Mounted === true);
        await settled(page);
        const found = await page.evaluate((rtl) => {
          // how far the drawn letters, or a face or mark, stand from the start and the end of a box
          const ink = (element: Element) => {
            if (!element.textContent || element.matches(".k2-row-lead")) return element.firstElementChild!.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(element);
            return range.getBoundingClientRect();
          };
          const from = (box: DOMRect, element: Element) => Math.round(rtl ? box.right - ink(element).right : ink(element).left - box.left);
          const to = (box: DOMRect, element: Element) => Math.round(rtl ? ink(element).left - box.left : box.right - ink(element).right);
          const rows = (root: Element) =>
            [...root.querySelectorAll(".k2-list[data-flush] > .k2-row")].map((row) => {
              const box = root.getBoundingClientRect();
              return [
                from(box, row.querySelector(".k2-row-lead:not(:empty)") ?? row.querySelector(".k2-row-title")!),
                to(box, row.querySelector(".k2-row-end")!),
              ];
            });
          const column = document.querySelector("[data-probe=column]")!;
          return {
            sections: [...document.querySelectorAll(".k2-sec")].map((section) => {
              const box = section.getBoundingClientRect();
              return {
                title: from(box, section.querySelector("h2")!),
                words: from(box, section.querySelector(".k2-sec-summary")!),
                rows: rows(section),
              };
            }),
            column: rows(column),
          };
        }, dir === "rtl");
        const edge = width < textEdge.phoneBelow ? textEdge.phone : textEdge.wide;
        const section = { title: edge, words: edge, rows: Array(2).fill([edge, edge]) };
        // faces and marks in a section that stays open, plain words in one that folds and has a body of its own
        expect(found.sections).toEqual([section, section]);
        expect(found.column).toEqual(Array(2).fill([32, 32]));
        expect((await measureV2Layout(page, { root: ".k2-sec" })).problems).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });
