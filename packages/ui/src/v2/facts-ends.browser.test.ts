import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-facts-ends.client";
import { measureV2Layout } from "./testing";

// Facts with ends (Fact end, test/v2-facts-ends.client.tsx): amounts, pencils and text buttons stand at the list's end
// edge, and each value takes the room up to its own end, so the wide amount of one row narrows no other row (the
// approved mockup's "Fällig" and "Zahlungsart" stay on one line on the phone); an end adds no height to its row, and an
// amount stands on its value's line. A list without ends keeps its two columns, its values with no box around them. At
// 1440 and 1024 px and on the phone, where a list with one label column keeps label and value side by side and one
// without stacks the label above its value and end.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-facts-ends.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const [width, column] of [
  [1440, 116],
  [1024, 116],
  [390, 104],
] as const)
  test(`${width} px: every end stands on the list's end edge, each value runs up to its own end, and no row grows`, async () => {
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
      const found = await page.evaluate(() => {
        const box = (element: Element) => element.getBoundingClientRect();
        // the first line box of a cell's words
        const line = (element: Element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
          return rects.length ? { top: rects[0]!.top, right: Math.max(...rects.map((rect) => rect.right)) } : undefined;
        };
        const lists = [...document.querySelectorAll<HTMLElement>(".k2-facts")];
        const section = (list: HTMLElement) => list.closest("section")?.querySelector("h2, h3")?.textContent ?? "";
        return lists.map((list) => {
          const style = getComputedStyle(list);
          const edge = box(list).right - Number.parseFloat(style.paddingRight);
          const pairs = [...list.querySelectorAll<HTMLElement>(".k2-fact-pair")];
          return {
            section: section(list),
            marked: list.hasAttribute("data-ends"),
            columns: style.gridTemplateColumns.split(" ").length,
            ends: list.querySelectorAll(".k2-fact-end").length,
            // the value's cell of a list without ends has no box of its own
            boxes: [...list.querySelectorAll(".k2-fact-main")].map((main) => getComputedStyle(main).display),
            rows: pairs.map((pair) => {
              const dt = pair.querySelector("dt")!;
              const dd = pair.querySelector("dd")!;
              const main = pair.querySelector(".k2-fact-main")!;
              const end = pair.querySelector(".k2-fact-end");
              const symbol = end?.querySelector(".k2-btn[data-icon-only] .k2-icon");
              const button = end?.querySelector(".k2-btn");
              const words = end && !button ? line(end) : undefined;
              const value = line(pair.querySelector(".k2-fact-value")!);
              // the lines the value's words take
              const range = document.createRange();
              range.selectNodeContents(pair.querySelector(".k2-fact-value")!);
              const tops = new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top)));
              return {
                label: dt.textContent,
                dt: { left: Math.round(box(dt).left), bottom: Math.round(box(dt).bottom) },
                dd: { top: Math.round(box(dd).top), height: Math.round(box(dd).height) },
                main: { left: Math.round(box(main).left), right: Math.round(box(main).right), height: Math.round(box(main).height) },
                end: end ? { left: Math.round(box(end).left), right: Math.round(box(end).right) } : undefined,
                edge: Math.round(edge),
                // what is seen at the end: the symbol of a pencil, the words of an amount or a time
                seen: symbol
                  ? Math.round(box(symbol).right)
                  : button
                    ? Math.round(line(button)!.right)
                    : words
                      ? Math.round(words.right)
                      : undefined,
                // an amount or a time on its value's first line
                drift: words && value ? Math.abs(words.top - value.top) : 0,
                button: button ? Math.round(box(button).height) : undefined,
                lines: tops.size,
              };
            }),
          };
        });
      });
      const ended = found.filter((list) => list.marked);
      expect(found.map((list) => [list.section, list.marked])).toEqual([
        ["Geld", true],
        ["Angaben", true],
        ["Verlauf", true],
        ["Ohne", false],
      ]);
      // a list without ends keeps its two columns, and its values stand in their dd as before
      const plain = found.find((list) => list.section === "Ohne")!;
      expect([plain.columns, plain.ends, plain.boxes]).toEqual([2, 0, ["contents", "contents"]]);
      // the approved mockup's case: beside the wide amount "− 1.500,00 €", the short values with a pencil keep one line
      const money = found.find((list) => list.section === "Geld")!;
      for (const label of ["Fällig", "Zahlungsart"])
        expect([label, money.rows.find((row) => row.label === label)?.lines]).toEqual([label, 1]);
      for (const list of ended) {
        const stacked = width === 390 && list.section === "Verlauf";
        for (const row of list.rows) {
          const name = `${list.section}/${row.label}`;
          // every row has its end cell, empty or not, at the list's end edge, and what is seen there ends on it
          expect([name, row.end?.right]).toEqual([name, row.edge]);
          if (row.seen !== undefined) expect([name, Math.abs(row.seen - row.edge) <= 1]).toEqual([name, true]);
          // the value runs up to 8 px before its own end
          expect([name, row.end!.left - row.main.right]).toEqual([name, 8]);
          // an amount or a time stands on its value's line
          expect([name, row.drift <= 1]).toEqual([name, true]);
          // a pencil or a text button adds no height: a value of one line keeps a row of 32 px
          if (row.main.height === 20) expect([name, row.dd.height]).toEqual([name, stacked ? 26 : 32]);
          if (stacked) {
            // the label stands above its value and end
            expect([name, row.dt.bottom <= row.dd.top]).toEqual([name, true]);
          } else {
            // label and value side by side; with one label column, the value 8 px after it
            expect([name, row.main.left > row.dt.left]).toEqual([name, true]);
            if (list.section !== "Verlauf") expect([name, row.main.left - row.dt.left]).toEqual([name, column + 8]);
          }
        }
        // the values of a list start on one edge
        expect(new Set(list.rows.map((row) => row.main.left)).size).toBe(1);
      }
      expect((await measureV2Layout(page)).problems).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 20_000);
