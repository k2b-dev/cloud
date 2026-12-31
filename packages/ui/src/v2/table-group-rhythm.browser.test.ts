import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-group-rhythm.client";

// A group's head is the same band in every table (test/v2-table-group-rhythm.client.tsx, #7367): 36 px high as the column
// heads, its words in the middle in regular weight, on the groups' ground with a line to its first row, in columns and
// in the phone form (#7567).
// `TABLE_GROUP_SHOTS=<dir>` keeps pictures.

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

/** The group heads that show: their height, the air above and under their words, their ground and their lines. */
const heads = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("tr[data-group] > td, .k2-table-phone .k2-bar[data-group]")]
      .filter((head) => head.getClientRects().length > 0)
      .map((head) => {
        const box = head.getBoundingClientRect();
        const row = head.querySelector(".k2-group-row")!;
        const words = row.getBoundingClientRect();
        const style = getComputedStyle(head);
        return {
          height: box.height,
          centred: Math.abs(words.top - box.top - (box.bottom - words.bottom)) <= 1,
          // the fixture's applications hand the name in as strong text
          weight: getComputedStyle(row.querySelector(".k2-group-label .k2-strong")!).fontWeight,
          background: style.backgroundColor,
          lineUnder: style.borderBottomColor,
          lineAbove: `${style.borderTopWidth} ${getComputedStyle(head, "::before").content}`,
        };
      }),
  );

for (const width of [1440, 390])
  test(`${width} px: a small table, a table with a phone form and a large table have the same group heads`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(3000);
    const errors = pageErrors(page);
    try {
      await open(page);
      const found = await heads(page);
      expect(found.length).toBe(6);
      for (const head of found)
        expect(head).toEqual({
          height: 36,
          centred: true,
          weight: "400",
          background: "rgb(248, 249, 250)",
          lineUnder: "rgb(232, 234, 237)",
          lineAbove: "0px none",
        });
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
