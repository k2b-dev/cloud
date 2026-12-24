import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import { technicalValues } from "../../test/v2-technical-values";
import type {} from "../../test/v2-technical-values.client";
import { measureV2Layout } from "./testing";

// A value read sign by sign (`Facts` with `mono`) breaks between its parts, never inside a word (#4342: an address broke
// as "genera/ted"). Only a part that is longer than its line breaks within it. Copied by hand it is the same value.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-technical-values.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

// a side column, a phone and a phone at double zoom
for (const width of [360, 390, 280])
  test(`${width} px: a technical value breaks after its signs`, async () => {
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
      // the text of each line, read from where each character stands
      const values = await page.evaluate(() =>
        [...document.querySelectorAll(".k2-fact-value[data-mono]")].map((element) => {
          const lines: string[] = [];
          let top: number | undefined;
          const range = document.createRange();
          const walker = document.createTreeWalker(element.querySelector(".k2-held")!, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode())
            for (let index = 0; index < node.textContent!.length; index += 1) {
              range.setStart(node, index);
              range.setEnd(node, index + 1);
              const box = range.getBoundingClientRect();
              if (top === undefined || Math.abs(box.top - top) > 4) lines.push("");
              lines.push(`${lines.pop()}${node.textContent![index]}`);
              top = box.top;
            }
          getSelection()!.selectAllChildren(element.querySelector(".k2-held")!);
          return { lines, copied: getSelection()!.toString() };
        }),
      );
      expect(values.map((value) => value.lines.join(""))).toEqual(technicalValues.map(([, value]) => value));
      expect(values.map((value) => value.copied)).toEqual(technicalValues.map(([, value]) => value));
      // both addresses and the dotted name need more than one line
      expect(values.filter((value) => value.lines.length > 1).length).toBeGreaterThanOrEqual(3);
      // a line that holds a sign ends on one; a line without a sign is a part longer than the line
      const signs = /[/.?&=#:,;_@+-]/;
      const inside = values.flatMap((value) => value.lines.slice(0, -1).filter((line) => signs.test(line) && !signs.test(line.at(-1)!)));
      expect(inside).toEqual([]);
      expect((await measureV2Layout(page, { root: "#root" })).problems).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
