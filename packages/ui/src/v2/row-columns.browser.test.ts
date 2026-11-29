import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-columns.client";
import { measureV2Layout } from "./testing";

// Rows with columns (test/v2-row-columns.client.tsx, a list of the day): on a wide screen every column's cells stand
// one under the other, also where a row leaves a cell out, and each row keeps one line of 40 px with its title whole
// before its note is cut; on the phone the time and the place fold into a quiet second line with the note ("09:30 ·
// Planung · bis 10:00 · Raum 2"), the urgency stays at the end of the title's line and the people stay out.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-columns.client.tsx", "dom"), launchBrowser()]);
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

type Box = { left: number; right: number; top: number; bottom: number; visible: boolean };

/** Per row: its height, the boxes of its title, note and cells, and the text of its folded line. */
const rows = (page: Page) =>
  page.evaluate(() => {
    const box = (element: Element | null): Box | null => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      const visible = getComputedStyle(element).display !== "none" && rect.width > 0;
      return {
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        visible,
      };
    };
    return [...document.querySelectorAll<HTMLElement>(".k2-list > .k2-row")].map((row) => {
      const cells = Object.fromEntries(
        [...row.querySelectorAll<HTMLElement>(".k2-row-cell")].map((cell) => [cell.style.getPropertyValue("--k2-col"), box(cell)]),
      );
      const title = row.querySelector(".k2-row-title");
      const fold = row.querySelector<HTMLElement>(".k2-row-fold");
      return {
        height: Math.round(row.getBoundingClientRect().height),
        title: box(title),
        titleCut: title ? title.scrollWidth > title.clientWidth + 1 : false,
        meta: box(row.querySelector(".k2-row-meta")),
        cells,
        // the second line as read: each shown part, with the "·" its stylesheet draws before it
        fold: fold
          ? [...fold.children]
              .filter((part) => getComputedStyle(part).display !== "none")
              .map((part) => {
                const before = getComputedStyle(part, "::before").content;
                return (before.startsWith('"') ? `${before.slice(1, -1)} ` : "") + (part as HTMLElement).innerText.trim();
              })
              .join(" ")
          : "",
        lead: box(row.querySelector(".k2-row-lead")),
      };
    });
  });

for (const width of [1440, 1024])
  test(`${width} px: the cells of a column stand one under the other, and every row keeps one line`, async () => {
    await withPage(width, async (page) => {
      const found = await rows(page);
      expect(found.length).toBe(4);
      // each column (by its place in the grid) starts at one x in every row that fills it
      const lefts = new Map<string, Set<number>>();
      for (const row of found)
        for (const [column, cell] of Object.entries(row.cells)) {
          if (!cell?.visible) continue;
          lefts.set(column, (lefts.get(column) ?? new Set()).add(cell.left));
        }
      expect(lefts.size).toBe(4);
      for (const [column, set] of lefts) expect([column, set.size]).toEqual([column, 1]);
      // the time stands before the lead, the rest after the note
      for (const row of found) {
        const time = Object.values(row.cells)[0]!;
        expect(time.right).toBeLessThanOrEqual(row.lead!.left);
      }
      // one line each: 40 px (rows in a section draw no line between them)
      expect(found.map((row) => row.height)).toEqual([40, 40, 40, 40]);
      // the long title is cut on its one line rather than pushing the columns (at 1024 px it cannot fit)
      const long = found[1]!;
      if (width === 1024) expect(long.titleCut).toBe(true);
      expect(long.title!.bottom - long.title!.top).toBeLessThanOrEqual(20);
      // a short title stays whole and its note follows it
      expect(found[0]!.titleCut).toBe(false);
      expect(found[0]!.meta!.left).toBeGreaterThanOrEqual(found[0]!.title!.right);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  });

test("390 px: time and place fold into the second line with the note, the urgency stays, the people go", async () => {
  await withPage(390, async (page) => {
    const found = await rows(page);
    expect(found.map((row) => row.fold)).toEqual([
      "09:30 · Planung · bis 10:00 · Raum 2",
      "12:00 · Messe 2026 · In Arbeit · Halle · 2/4 · zuletzt geändert von Ottilie Brandner",
      "17:00",
      "18:00 · Ideen · Prüfung",
    ]);
    for (const row of found) {
      const cells = Object.values(row.cells).filter((cell): cell is Box => !!cell);
      const shown = cells.filter((cell) => cell.visible);
      // the second line stands under the title
      const time = shown[0]!;
      expect(time.top).toBeGreaterThanOrEqual(row.title!.bottom - 1);
      // no person is drawn; an urgency stands on the title's line, at its end
      expect(shown.length).toBeLessThanOrEqual(3);
    }
    // a row keeps the phone's 60 px with its hidden end: the end's button reaches into the row instead of growing it;
    // the long title takes a second line
    expect(found.filter((_, index) => index !== 1).map((row) => row.height)).toEqual([60, 60, 60]);
    const urgent = found[1]!;
    const urgency = Object.values(urgent.cells).find(
      (cell) => cell?.visible && cell.top < urgent.title!.bottom && cell.left >= urgent.title!.right,
    );
    expect(urgency).toBeDefined();
    // the long title takes two lines at most
    expect(urgent.title!.bottom - urgent.title!.top).toBeLessThanOrEqual(40);
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
});

test("a cell takes a colour of meaning from Text tone and keeps the cell's type", async () => {
  await withPage(1440, async (page) => {
    const late = await page.locator(".k2-row-cell .k2-text[data-tone='bad']").evaluate((text) => {
      const style = getComputedStyle(text);
      const cell = getComputedStyle(text.closest(".k2-row-cell")!);
      return { colour: style.color, size: style.fontSize, line: style.lineHeight, weight: style.fontWeight, cellSize: cell.fontSize };
    });
    const bad = await page.evaluate(() => getComputedStyle(document.body).getPropertyValue("--k2-bad").trim());
    expect(late).toEqual({ colour: late.colour, size: "12px", line: "16px", weight: "500", cellSize: "12px" });
    expect(bad).toBe("#b91c1c");
    expect(late.colour).toBe("rgb(185, 28, 28)");
  });
});

test("the list and its rows keep their roles, and each row opens by its title alone", async () => {
  await withPage(1440, async (page) => {
    expect(await page.getByRole("list", { name: "Heute" }).getByRole("listitem").count()).toBe(4);
    await expect(page.getByRole("link", { name: "Wochenplanung", exact: true }).count()).resolves.toBe(1);
  });
});
