import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-head-facts.client";
import { measureV2Layout } from "./testing";

// A record's head shows every fact it is given (test/v2-record-head-facts.client.tsx): five as Mail's reader has them
// stand in the white row under the head and wrap where the row ends. Once the head cut after four without a word, and
// Mail's "Liest mit" was gone. Every value stands on the face line, so a face or a control never changes a row's height.
// The page loads Onest and the icon font: where the row wraps depends on the widths of the words, and the engines'
// fallback fonts differ by 30 px. `RECORD_HEAD_SCREENSHOTS=<dir>` keeps light pictures.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";
const shots = process.env.RECORD_HEAD_SCREENSHOTS;

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-record-head-facts.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>, search = "") => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    // the page's own fonts, so both engines lay the facts out with the same widths (their fallbacks differ by 30 px)
    await page.route("http://record-head-facts.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return path === "/"
        ? route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
          })
        : route.fulfill({ path: resolve(dist, `.${path}`) });
    });
    await page.goto(`http://record-head-facts.test/${search}`);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.fonts.check("500 13px Onest"))).toBe(true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const facts = (page: Page) =>
  page.evaluate(() => {
    const head = document.querySelector<HTMLElement>(".k2-pane[data-detail] .k2-ohead-more")!;
    const room = head.getBoundingClientRect();
    const boxes = [...head.querySelectorAll<HTMLElement>(".k2-ohead-fact")].map((fact) => ({
      label: fact.querySelector("dt")!.textContent,
      box: fact.getBoundingClientRect(),
      shown: fact.checkVisibility() && fact.getBoundingClientRect().width > 0,
      // its value stands whole: nothing of it cut at its own edge
      whole: fact.querySelector("dd")!.scrollWidth <= fact.querySelector("dd")!.clientWidth + 0.5,
    }));
    const overlaps = boxes.some((one, index) =>
      boxes
        .slice(index + 1)
        .some(
          (two) =>
            one.box.left < two.box.right - 0.5 &&
            two.box.left < one.box.right - 0.5 &&
            one.box.top < two.box.bottom - 0.5 &&
            two.box.top < one.box.bottom - 0.5,
        ),
    );
    const rows = new Set(boxes.map((fact) => Math.round(fact.box.top))).size;
    return {
      labels: boxes.filter((fact) => fact.shown).map((fact) => fact.label),
      whole: boxes.every((fact) => fact.whole),
      inside: boxes.every(
        (fact) => fact.box.left >= room.left - 0.5 && fact.box.right <= room.right + 0.5 && fact.box.bottom <= room.bottom + 0.5,
      ),
      overlaps,
      rows,
    };
  });

/** Where the column's content starts, and the height of the white row. */
const place = (page: Page) =>
  page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>('[data-k2-part="Pane"][data-detail]')!;
    const row = pane.querySelector<HTMLElement>(".k2-ohead-more")!.getBoundingClientRect();
    const first = pane.querySelector<HTMLElement>(".k2-scroll > :not([data-slot='head'])")!.getBoundingClientRect();
    return { row: Math.round(row.height), content: Math.round(first.top) };
  });

for (const width of [320, 390, 1440])
  test(`${width} px: every fact and the quiet line stand whole, including the text inside each chip`, async () => {
    await withPage(
      width,
      async (page) => {
        const head = page.locator(".k2-pane[data-detail]");
        const chips = head.locator(".k2-ohead-fact .k2-chip-text");
        expect(await chips.count()).toBe(3);
        for (const chip of await chips.all()) {
          expect(await chip.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
        }
        // the quiet line stands on one line: cut, its words are in its tooltip, and on the phone whole in the white row
        const meta = await head.locator(".k2-ohead-meta").evaluate((el) => ({ text: el.textContent, title: (el as HTMLElement).title }));
        expect(meta.title).toBe(meta.text!);
        if (width < 1024) expect(await head.locator(".k2-ohead-whole > span").innerText()).toBe(meta.text!);
        const amounts = head.locator('.k2-chip[data-kind="amount"]');
        expect(await amounts.count()).toBe(2);
        for (const amount of await amounts.all()) {
          expect(
            await amount.evaluate((el) => {
              const text = el.querySelector(".k2-chip-text")!;
              const range = document.createRange();
              range.selectNodeContents(text);
              const arrow = el.querySelector(".k2-icon")!.getBoundingClientRect();
              const line = text.getBoundingClientRect();
              return range.getClientRects().length === 1 && arrow.bottom > line.top && arrow.top < line.bottom;
            }),
          ).toBe(true);
        }
        expect(await facts(page)).toMatchObject({ whole: true, inside: true, overlaps: false });
        if (shots) await page.screenshot({ path: `${shots}/record-head-amount-light-${width}.png` });
      },
      "?amounts",
    );
  });

const all = ["Stand", "Zuständig", "Verknüpft", "Tags", "Liest mit"];

for (const width of [1440, 390])
  test(`${width} px: five facts all show in the white row, whole, none over another`, async () => {
    await withPage(width, async (page) => {
      const { rows, ...found } = await facts(page);
      expect(found).toEqual({ labels: all, whole: true, inside: true, overlaps: false });
      expect(rows).toBeGreaterThan(1);
      expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
      if (shots) await page.screenshot({ path: `${shots}/record-head-five-light-${width}.png` });
    });
  });

// A fact that wraps to a line of its own grows the white row by exactly that line: the value's face line (24 px) and the
// gap of the lines (4 px, 2 px on the phone), and what follows moves by as much. An app whose fact comes and goes while
// the page is open keeps it in place (with a quiet value) where that line would move its content.
for (const width of [1440, 390])
  test(`${width} px: a fact that wraps and comes and goes moves what follows by its line, no more`, async () => {
    await withPage(width, async (page) => {
      const five = await place(page);
      const lines = (await facts(page)).rows;
      await page.evaluate(() => window.__reading?.(false));
      await settled(page);
      const four = await place(page);
      expect((await facts(page)).labels).toEqual(all.slice(0, 4));
      const way = (lines - (await facts(page)).rows) * (width < 1024 ? 26 : 28);
      expect({ row: five.row - four.row, content: five.content - four.content }).toEqual({ row: way, content: way });
      await page.evaluate(() => window.__reading?.(true));
      await settled(page);
      expect(await place(page)).toEqual(five);
    });
  });

/** Each value's box by its row, and whether what stands in it (a face, a control) stays inside it. */
const values = (page: Page) =>
  page.evaluate(() => {
    const row = document.querySelector<HTMLElement>(".k2-pane[data-detail] .k2-ohead-more")!;
    const found = [...row.querySelectorAll<HTMLElement>(".k2-ohead-fact > dd:not(.k2-ohead-hint)")].map((value) => {
      const box = value.getBoundingClientRect();
      const inner = [...value.querySelectorAll(".k2-av, .k2-btn")].map((part) => part.getBoundingClientRect());
      return {
        top: Math.round(box.top),
        bottom: Math.round(box.bottom),
        held: inner.every((part) => part.top >= box.top - 0.5 && part.bottom <= box.bottom + 0.5),
      };
    });
    return { row: Math.round(row.getBoundingClientRect().height), values: found };
  });

// Every value stands on the face line (24 px), its content centred: a word, a face and a control in one row share the
// value's top and bottom, and the row keeps its height when its only face goes. Before, a word stood 2 px above a face
// beside it, and a row whose face came and went moved by 4 px.
for (const width of [1440, 390])
  test(`${width} px: a word, a face and a control share one face line, and a face that goes moves nothing`, async () => {
    await withPage(width, async (page) => {
      const withFace = await values(page);
      // the longest line of the row
      const line = (top: number) => withFace.values.filter((value) => value.top === top);
      const row = withFace.values.map((value) => line(value.top)).sort((a, b) => b.length - a.length)[0]!;
      expect(row.length).toBeGreaterThan(1);
      expect(new Set(row.map((value) => value.top)).size).toBe(1);
      expect(new Set(row.map((value) => value.bottom)).size).toBe(1);
      expect(withFace.values.map((value) => value.bottom - value.top)).toEqual(withFace.values.map(() => 24));
      expect(withFace.values.every((value) => value.held)).toBe(true);
      await page.evaluate(() => window.__face?.(false));
      await settled(page);
      const without = await values(page);
      expect(without.values.map((value) => value.bottom - value.top)).toEqual(withFace.values.map(() => 24));
      // on the phone a fact takes the line before it once the face has left it room
      if (width >= 1024) expect(without).toEqual(withFace);
    });
  });
