import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-group-rhythm.client";

// A group's head in a small table stands as a group inside a list (test/v2-table-group-rhythm.client.tsx, rule 9): 16 px
// of air above its words against a row's 10, 6 px under them, the row's type in 600, one clear line above it that lies
// over the quiet line of the row before, and no line under it. The first group draws no line and 12 px of air. A large
// table keeps its tinted 36 px band. Without a window, the phone form's group heads take the same rhythm. Before, a
// small table's group head was a 36 px row with its words in the middle, no more air than a row and a quiet line under
// it, and the phone form's a tinted 36 px bar. `TABLE_GROUP_SHOTS=<dir>` keeps pictures.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
const shots = process.env.TABLE_GROUP_SHOTS;

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-table-group-rhythm.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (page: Page) => {
  await page.route("http://table-group.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    });
  });
  await page.goto("http://table-group.test/");
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__k2Mounted === true);
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
};

/** The group heads of one table: their height, the air above and under their words, the lines around them. */
const heads = (page: Page, label: string) =>
  page.evaluate((label) => {
    const table = document.querySelector(`table[aria-label="${label}"]`)!;
    const rows = Array.from(table.querySelectorAll<HTMLTableRowElement>("tbody > tr"));
    return rows.flatMap((row, index) => {
      if (!row.hasAttribute("data-group")) return [];
      const cell = row.cells[0]!;
      const box = cell.getBoundingClientRect();
      const words = cell.querySelector(".k2-group-row")!.getBoundingClientRect();
      const style = getComputedStyle(cell);
      const line = getComputedStyle(cell, "::before");
      const before = rows[index - 1]?.cells[0];
      return [
        {
          height: Math.round(box.height),
          above: Math.round(words.top - box.top),
          under: Math.round(box.bottom - words.bottom),
          weight: getComputedStyle(cell.querySelector(".k2-group-row")!).fontWeight,
          lineUnder: style.borderBottomWidth,
          // the clear line lies on the last pixel of the row before, over its quiet line
          lineAbove:
            line.content === "none" || line.content === "normal"
              ? null
              : {
                  top: line.top,
                  height: line.height,
                  onRowBefore: before ? Math.abs(before.getBoundingClientRect().bottom - box.top) < 0.5 : false,
                },
          background: style.backgroundColor,
        },
      ];
    });
  }, label);

/** The air above and under the words of a row: its gap, which a group head's air must exceed by half (rule 9). */
const rowGap = (page: Page, label: string) =>
  page.evaluate((label) => {
    const row = document.querySelector(`table[aria-label="${label}"] tbody > tr:not([data-group])`)!;
    return Math.round((row.getBoundingClientRect().height - 20) / 2);
  }, label);

for (const width of [1440, 390])
  test(`${width} px: a small table's group heads stand as a list's, a large table keeps its band`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(3000);
    const errors = pageErrors(page);
    try {
      await open(page);
      const [first, second] = await heads(page, "Speicher");
      expect(first).toMatchObject({ height: 38, above: 12, under: 6, weight: "600", lineUnder: "0px", lineAbove: null });
      expect(second).toMatchObject({
        height: 42,
        above: 16,
        under: 6,
        weight: "600",
        lineUnder: "0px",
        lineAbove: { top: "-1px", height: "1px", onRowBefore: true },
      });
      expect(second!.above).toBeGreaterThanOrEqual(1.5 * (await rowGap(page, "Speicher")));
      // the large table: its band of 36 px on the surface, no grey band (on the phone its phone form stands instead, below)
      if (width >= 480)
        for (const band of await heads(page, "Speicher groß")) {
          expect(band.height).toBe(36);
          expect(band.lineAbove).toBeNull();
          expect(band.background).toBe("rgb(255, 255, 255)");
        }
      // the phone form of a table: its group heads stand as a list's too
      if (width < 480) {
        /** The group heads of the phone form that follows the table with this label. */
        const phoneBars = (label: string) =>
          page.evaluate((label) => {
            const form = document.querySelector(`table[aria-label="${label}"]`)!.closest(".k2-table-scroll")!.nextElementSibling!;
            const list = form.querySelector(".k2-list")!;
            const items = Array.from(list.children).filter((child) => !child.classList.contains("k2-hidden-text"));
            return items.flatMap((item, index) => {
              if (!item.classList.contains("k2-bar")) return [];
              const box = item.getBoundingClientRect();
              const words = item.querySelector(".k2-group-row")!.getBoundingClientRect();
              const style = getComputedStyle(item);
              const before = items[index - 1]?.getBoundingClientRect();
              return [
                {
                  above: Math.round(words.top - box.top - Number.parseFloat(style.borderTopWidth)),
                  under: Math.round(box.bottom - words.bottom),
                  lineAbove: style.borderTopWidth,
                  lineUnder: style.borderBottomWidth,
                  weight: style.fontWeight,
                  overRowBefore: before ? Math.abs(before.bottom - 1 - box.top) < 0.5 : null,
                  height: Math.round(box.height),
                  background: style.backgroundColor,
                },
              ];
            });
          }, label);
        const bars = (await phoneBars("Speicher Telefon")).map(({ height: _height, background: _background, ...bar }) => bar);
        expect(bars).toEqual([
          { above: 12, under: 6, lineAbove: "0px", lineUnder: "0px", weight: "600", overRowBefore: null },
          { above: 16, under: 6, lineAbove: "1px", lineUnder: "0px", weight: "600", overRowBefore: true },
        ]);
        // the phone form of the large table keeps its 36 px bars on the surface, as the large table keeps its band
        const large = await phoneBars("Speicher groß");
        expect(large.length).toBe(2);
        for (const bar of large) {
          expect(bar.height).toBe(36);
          expect(bar.background).toBe("rgb(255, 255, 255)");
        }
      }
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: join(shots, `table-group-after-light-${width}.png`) });
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

// #6644: groups that are only headings (`groupsFold={false}`) offer no arrow: the name starts where the words of a row
// without an arrow start, the head keeps its height, and nothing in it takes the focus.
for (const width of [1440, 390])
  test(`${width} px: groups that are headings have no button, and their names stand on the rows' text edge`, async () => {
    const read = async (headings: boolean) => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(3000);
      const errors = pageErrors(page);
      try {
        await page.addInitScript((headings) => {
          window.__groupHeadings = headings;
        }, headings);
        await open(page);
        const found = await page.evaluate(() => {
          const words = (element: Element) => {
            const range = document.createRange();
            range.selectNodeContents(element);
            return range.getBoundingClientRect();
          };
          return [...document.querySelectorAll<HTMLElement>("tr[data-group], .k2-table-phone .k2-bar[data-group]")]
            .filter((head) => head.getClientRects().length > 0)
            .map((head) => {
              const next = head.nextElementSibling!;
              const row = next.querySelector(".k2-row-title") ?? next.querySelector("td")!;
              return {
                buttons: head.querySelectorAll("button").length,
                text: head.innerText.replace(/\s+/g, " ").trim(),
                height: head.getBoundingClientRect().height,
                indent: Math.round(words(head.querySelector(".k2-group-label")!).left - words(row).left),
              };
            });
        });
        expect(errors).toEqual([]);
        return found;
      } finally {
        await page.close();
      }
    };
    const [headings, folding] = await Promise.all([read(true), read(false)]);
    expect(headings.length).toBe(6);
    for (const [index, head] of headings.entries())
      expect(head).toEqual({ buttons: 0, text: index % 2 ? "Weitere 2" : "Standard 2", height: folding[index]!.height, indent: 0 });
    for (const head of folding) expect([head.buttons, head.indent > 0]).toEqual([1, true]);
  }, 30_000);

// #6916: a head's words are running text. Figures of equal width left a gap beside each 1 of "arrived Mon, 14 Sep".
for (const width of [1440, 390])
  test(`${width} px: a group head's figures stand as in running text, and its total stays at the far edge`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(3000);
    const errors = pageErrors(page);
    try {
      await page.addInitScript(() => {
        window.__groupWords = true;
      });
      await open(page);
      const found = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2-group-row")]
          .filter((head) => head.getClientRects().length > 0)
          .flatMap((head) =>
            [".k2-group-row-count", ".k2-group-row-meta"].map((part) => {
              const words = head.querySelector<HTMLElement>(part)!;
              const own = words.textContent;
              const measure = (text: string) => {
                words.textContent = text;
                const box = words.getBoundingClientRect();
                return { width: box.width, right: box.right };
              };
              const [ones, zeros] = [measure("11111111"), measure("00000000")];
              words.textContent = own;
              return { part, narrow: ones.width < zeros.width - 4, moved: Math.abs(ones.right - zeros.right) };
            }),
          ),
      );
      expect(found.length).toBeGreaterThanOrEqual(8);
      for (const each of found) {
        expect(each.narrow).toBe(true);
        // the total ends on its edge whatever its figures are
        if (each.part === ".k2-group-row-meta") expect(each.moved).toBeLessThan(0.5);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
