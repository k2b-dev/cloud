import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-facts-links.client";

// Linked values among facts for a finger (test/v2-facts-links.client.tsx): the name and the first line of the value stand
// on one baseline, also where the value or the name takes two lines, with a copy button, a sign or an end beside it. The
// link stays 44 px high, and a row of one line keeps the height it had. With a mouse nothing differs from a row of words.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-facts-links.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const read = async (width: number, touch: boolean, zoom = 1) => {
  const page = await browser.newPage({ viewport: { width, height: 4000 }, hasTouch: touch });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de" style="font-size: ${zoom * 100}%"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    const found = await page.evaluate(() => {
      // the baseline of a cell's first word: the lower edge of a box without height that stands before it
      const baseline = (cell: Element) => {
        const texts = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        let text = texts.nextNode();
        while (text && (!text.textContent?.trim() || text.parentElement?.closest(".k2-hidden-text"))) text = texts.nextNode();
        if (!text) return undefined;
        const probe = document.createElement("span");
        probe.style.cssText = "display: inline-block; width: 0; height: 0;";
        text.parentNode!.insertBefore(probe, text);
        const { bottom } = probe.getBoundingClientRect();
        probe.remove();
        return bottom;
      };
      const wordsMiddle = (cell: Element) => {
        const texts = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        let text = texts.nextNode();
        while (text && (!text.textContent?.trim() || text.parentElement?.closest(".k2-hidden-text"))) text = texts.nextNode();
        if (!text) return undefined;
        const range = document.createRange();
        range.selectNodeContents(text);
        const box = range.getClientRects()[0]!;
        return box.top + box.height / 2;
      };
      const middle = (part: Element) => {
        const box = part.getBoundingClientRect();
        return box.top + box.height / 2;
      };
      /** How many pixels take a press on a control, down the line through its middle. */
      const tall = (control: Element) => {
        const box = control.getBoundingClientRect();
        let pixels = 0;
        for (let y = Math.round(box.top) - 30; y < box.bottom + 30; y += 1)
          if (control.contains(document.elementFromPoint(box.left + box.width / 2, y + 0.5))) pixels += 1;
        return pixels;
      };
      return [...document.querySelectorAll<HTMLElement>("[data-case]")].flatMap((each) =>
        [...each.querySelectorAll<HTMLElement>(".k2-fact-pair")].map((pair) => {
          const [name, cell] = [pair.querySelector("dt")!, pair.querySelector("dd")!];
          const value = pair.querySelector(".k2-fact-value")!;
          // a link that is the whole value; one among other parts of an `Inline` keeps the height of its line
          const link = pair.querySelector(".k2-held > a");
          const button = pair.querySelector(".k2-held > .k2-btn");
          const line = baseline(value)!;
          const boxes = [name, cell].map((part) => part.getBoundingClientRect());
          const beside = [...pair.querySelectorAll(".k2-fact-main > .k2-btn, .k2-fact-end > .k2-btn")].map((part) => middle(part) - line);
          // the words at the end lie in a flex box, so their line is measured by its middle
          const words = [...pair.querySelectorAll(".k2-fact-sign, .k2-fact-end")].map(wordsMiddle).filter((at) => at !== undefined);
          return {
            row: `${each.dataset.case}/${name.textContent}`,
            stacked: name.getBoundingClientRect().bottom <= cell.getBoundingClientRect().top + 0.5,
            off: baseline(name)! - line,
            // a button's middle stands 4 to 5 px above the baseline of its line, the middle of its small letters
            beside,
            words: words.map((at) => at - wordsMiddle(value)!),
            height: Math.max(...boxes.map((box) => box.bottom)) - Math.min(...boxes.map((box) => box.top)),
            link: link && !link.matches(".k2-btn") ? link.getBoundingClientRect().height : undefined,
            area: button ? tall(button) : undefined,
          };
        }),
      );
    });
    expect(errors).toEqual([]);
    return found;
  } finally {
    await page.close();
  }
};

for (const [width, zoom] of [
  [390, 1],
  [1440, 1],
  [390, 1.5],
] as const)
  test(`${width} px for a finger${zoom === 1 ? "" : ", large text"}: name, value and what stands beside them share one line`, async () => {
    const rows = await read(width, true, zoom);
    expect(rows.length).toBe(8 * 4 + 3 + 4 + 4 * 4 - 1);
    for (const row of rows) {
      if (!row.stacked) expect([row.row, Math.abs(row.off) <= 1]).toEqual([row.row, true]);
      expect([row.row, row.words.every((off) => Math.abs(off) <= 1)]).toEqual([row.row, true]);
      expect([row.row, row.beside.every((off) => off <= -2 && off >= -7)]).toEqual([row.row, true]);
      if (row.link !== undefined) expect([row.row, row.link >= 44 - 0.01]).toEqual([row.row, true]);
    }
    // a button with a link stands like the same button without one, and a finger has 44 px of it
    for (const form of ["buttons", "buttons-plain", "buttons-lines", "buttons-inline"]) {
      const [plain, linked] = ["Taste", "Linktaste"].map((name) => rows.find((row) => row.row === `${form}/${name}`)!);
      expect([form, linked!.height, linked!.off]).toEqual([form, plain!.height, plain!.off]);
      expect([form, linked!.area! >= 44]).toEqual([form, true]);
    }
    // a link of one line beside its name keeps the row at 44 px
    if (zoom === 1) expect(rows.find((row) => row.row === "fixed/Kunde")!.height).toBe(44);
  }, 20_000);

test("with a mouse a row with a link stands like a row of words", async () => {
  const rows = await read(1440, false);
  const row = (name: string) => rows.find((each) => each.row === name)!;
  expect(row("fixed/Kunde").height).toBe(row("fixed/Auftrag").height);
  // (a chip is higher than a line of words, with a link or without one)
  for (const each of rows.filter(({ row }) => !row.endsWith("Linkmarke")))
    expect([each.row, Math.abs(each.off) <= 1]).toEqual([each.row, true]);
}, 20_000);
