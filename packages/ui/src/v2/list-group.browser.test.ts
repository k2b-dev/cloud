import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-list-group.client";
import { measureV2Layout } from "./testing";

// The head of a group is one in every form (test/v2-list-group.client.tsx): `ListGroup` in a `List`, the groups of a
// `VirtualList` and the bars of a list that loads look and measure like the heads in a `Table` beside them. The days of
// a history are no such heads and keep their look: 600, quiet, with air and without a ground or a line.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-list-group.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>, { theme = "light", long = false } = {}) => {
  const page = await browser.newPage({ viewport: { width, height: 1400 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui" data-theme="${theme}"><div id="root"></div></body></html>`,
    );
    await page.evaluate((long) => {
      window.__longGroup = long;
    }, long);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** What a person sees of each visible head: its box, its ground and line, and where its words stand in it. */
const heads = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const light = (colour: string) => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = colour;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((value) => {
        const part = value / 255;
        return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const contrast = (one: string, other: string) => {
      const [low, high] = [light(one), light(other)].sort((a, b) => a - b);
      return (high! + 0.05) / (low! + 0.05);
    };
    const look = (head: HTMLElement) => {
      const box = head.getBoundingClientRect();
      const style = getComputedStyle(head);
      const label = head.querySelector<HTMLElement>(".k2-group-label");
      const count = head.querySelector<HTMLElement>(".k2-list-group-count, .k2-group-row-count");
      const text = label && getComputedStyle(label);
      return {
        height: box.height,
        ground: style.backgroundColor,
        line: `${style.borderTopWidth} ${style.borderBottomWidth} ${style.borderBottomWidth === "0px" ? "" : style.borderBottomColor}`.trim(),
        type: text && `${text.fontSize} ${text.fontWeight} ${text.color}`,
        // where the words stand in the head, to half a pixel
        left: label && Math.round(label.getBoundingClientRect().left - box.left),
        top: label && Math.round((label.getBoundingClientRect().top - box.top) * 2) / 2,
        quiet: count && getComputedStyle(count).color,
        contrast:
          count &&
          text &&
          Math.min(contrast(text.color, style.backgroundColor), contrast(getComputedStyle(count).color, style.backgroundColor)),
      };
    };
    const all = (selector: string) =>
      [...document.querySelectorAll<HTMLElement>(selector)].filter((head) => head.getClientRects().length > 0).map(look);
    return {
      table: all(":is(tr[data-group] > td, .k2-table-phone .k2-bar[data-group])"),
      list: all('[aria-label="Liste"] > .k2-list-group'),
      long: all('[aria-label="Lange Liste"] .k2-list-group'),
      loading: all(".k2-loading > .k2-list-group"),
      days: all('[aria-label="Heute"] > .k2-list-group, [aria-label="Verlauf"] .k2-list-group'),
    };
  });

for (const theme of ["light", "dark"])
  for (const width of [1440, 390])
    test(
      `${theme}, ${width} px: the head of a group is the same in a list, a long list and a table; a day keeps its look`,
      () =>
        withPage(
          width,
          async (page) => {
            const { table, list, long, loading, days } = await heads(page);
            const [head] = table;
            expect(head!.height).toBe(36);
            expect(head!.type).toStartWith("13px 400");
            expect(head!.line).toMatch(/^0px 1px \S/);
            expect(table).toHaveLength(2);
            for (const own of [list, long]) {
              // a table's words stand after the chevron that folds the group, a list's at the edge
              expect(own).toEqual(table.map((head, at) => ({ ...head, left: width === 390 ? 16 : 20, top: own[at]!.top })));
              for (const [at, { top }] of own.entries()) expect(Math.abs(top! - table[at]!.top!)).toBeLessThanOrEqual(0.5);
            }
            for (const { contrast } of table) expect(contrast).toBeGreaterThanOrEqual(4.5);
            // the bars of a list that loads stand in the same heads
            expect(loading.map(({ height, ground, line }) => ({ height, ground, line }))).toEqual(
              table.map(({ height, ground, line }) => ({ height, ground, line })),
            );
            expect(days).toHaveLength(3);
            for (const day of days) {
              expect(day).toMatchObject({
                ground: "rgba(0, 0, 0, 0)",
                line: "0px 0px",
                type: expect.stringContaining("13px 600"),
                top: 16,
              });
              expect(day.type).not.toContain(head!.type!.slice(9));
            }
            expect((await measureV2Layout(page)).problems).toEqual([]);
          },
          { theme },
        ),
      20_000,
    );

test("the label and the count are entries of the list, and the action stands at the end of the line", () =>
  withPage(1440, async (page) => {
    const list = page.getByRole("list", { name: "Liste", exact: true });
    expect(await list.getByRole("listitem").allTextContents()).toEqual([
      "Werkstatt20",
      "Ada Renz",
      "Felix Thal",
      "Lager1.284Alle zeigen",
      "Lena Hartwig",
      "Jonas Kern",
    ]);
  }));

for (const width of [1440, 390])
  test(`${width} px: a long name stays on its line, and its tip says it in full`, () =>
    withPage(
      width,
      async (page) => {
        const { table, list, long } = await heads(page);
        expect([...table, ...list, ...long].map(({ height }) => height)).toEqual(Array(6).fill(36));
        await settled(page);
        for (const name of ["Liste", "Lange Liste"]) {
          const label = page.getByRole("list", { name, exact: true }).locator(".k2-group-label").first();
          const count = page.getByRole("list", { name, exact: true }).locator(".k2-list-group-count").first();
          expect(await label.evaluate((text) => text.scrollWidth > text.clientWidth)).toBe(true);
          expect((await count.boundingBox())!.width).toBeGreaterThan(10);
          await hoverInPlace(label);
          await page
            .locator(".k2-tip:visible")
            .filter({ hasText: (await label.textContent())! })
            .waitFor();
          await page.mouse.move(0, 0);
        }
      },
      { long: true },
    ));
