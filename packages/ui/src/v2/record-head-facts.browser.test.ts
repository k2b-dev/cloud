import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-head-facts.client";
import { measureV2Layout } from "./testing";

// A record's head shows every fact it is given (test/v2-record-head-facts.client.tsx): five as Mail's reader has them
// wrap to a second line on a wide screen and stand two by two with a third row on the phone. Before, the head cut
// after four without a word, and Mail's "Liest mit" was gone. `RECORD_HEAD_SCREENSHOTS=<dir>` keeps light pictures.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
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

const facts = (page: Page) =>
  page.evaluate(() => {
    const head = document.querySelector<HTMLElement>('[data-k2-part="Pane"][data-detail] [data-k2-part="RecordHead"]')!;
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
    const rows = [...new Set(boxes.map((fact) => Math.round(fact.box.top)))].map(
      (top) => boxes.filter((fact) => Math.round(fact.box.top) === top).length,
    );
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

/** Where the column's content starts, and the head's height. */
const place = (page: Page) =>
  page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>('[data-k2-part="Pane"][data-detail]')!;
    const head = pane.querySelector<HTMLElement>('[data-k2-part="RecordHead"]')!.getBoundingClientRect();
    const first = pane.querySelector<HTMLElement>(".k2-scroll > :not([data-slot='head'])")!.getBoundingClientRect();
    return { head: Math.round(head.height), content: Math.round(first.top) };
  });

const all = ["Stand", "Zuständig", "Verknüpft", "Tags", "Liest mit"];

test("1440 px: five facts all show, the fifth wraps to a second line, none overlaps or leaves the head", async () => {
  await withPage(1440, async (page) => {
    const found = await facts(page);
    expect(found).toEqual({ labels: all, whole: true, inside: true, overlaps: false, rows: [4, 1] });
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    if (shots) await page.screenshot({ path: `${shots}/record-head-five-light-1440.png` });
  });
});

test("390 px: five facts stand two by two with a third row, all whole", async () => {
  await withPage(390, async (page) => {
    const found = await facts(page);
    expect(found).toEqual({ labels: all, whole: true, inside: true, overlaps: false, rows: [2, 2, 1] });
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    if (shots) await page.screenshot({ path: `${shots}/record-head-five-light-390.png` });
  });
});

// Who reads along comes and goes while the page is open. Where the fifth fact wraps, its row comes and goes with it:
// the head grows by that row and what follows moves. The test pins exactly that, so a change in it is seen.
for (const width of [1440, 390])
  test(`${width} px: a fifth fact that comes and goes moves what follows by its row only`, async () => {
    await withPage(width, async (page) => {
      const five = await place(page);
      await page.evaluate(() => window.__reading?.(false));
      await settled(page);
      const four = await place(page);
      expect((await facts(page)).labels).toEqual(all.slice(0, 4));
      const grown = five.head - four.head;
      // the row it takes: its label over its value (the facts' row gap included)
      expect(grown).toBeGreaterThan(0);
      expect(five.content - four.content).toBe(grown);
      console.info(`record-head-facts ${width}: a fifth fact grows the head by ${grown} px`);
      await page.evaluate(() => window.__reading?.(true));
      await settled(page);
      expect(await place(page)).toEqual(five);
    });
  });
