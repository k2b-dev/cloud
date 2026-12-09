import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-tree-lines.client";
import { measureV2Layout } from "./testing";

// Tree lines in a list of rows at levels (List treeLines, test/v2-tree-lines.client.tsx, a note's "Inhalt"): a 1 px line
// per ancestor level and a short elbow into the row; a line ends at the elbow of the last child of its level, none runs
// past the last row, and no line reaches the text.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-tree-lines.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, dark: boolean, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"${dark ? ' data-theme="dark"' : ""}><div id="root"></div></body></html>`,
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

/** Per row: its title, its level, and its lines as segments of the row (x, from y, to y), read from its background. */
const lines = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".k2-list > .k2-row")].map((row) => {
      const style = getComputedStyle(row);
      const box = row.getBoundingClientRect();
      const images = style.backgroundImage === "none" ? [] : style.backgroundImage.split(/,\s*(?=linear-gradient)/);
      const range = document.createRange();
      range.selectNodeContents(row.querySelector(".k2-row-l1")!);
      const text = range.getBoundingClientRect().left - box.left;
      // the layers' places and sizes as the row lays them out: a probe of each in a box of the row's size
      const frame = document.createElement("div");
      frame.style.cssText = `position:fixed;left:0;top:0;width:${box.width}px;height:${box.height}px;`;
      document.body.append(frame);
      const split = (value: string) => value.split(/,(?![^(]*\))/).map((one) => one.trim());
      const positions = split(style.backgroundPosition);
      const sizes = split(style.backgroundSize);
      const segments = images.map((_, index) => {
        const [left, top] = positions[index]!.split(/\s+(?![^(]*\))/);
        const [width, height] = sizes[index]!.split(/\s+(?![^(]*\))/);
        const probe = document.createElement("i");
        probe.style.cssText = `position:absolute;left:${left};top:${top};width:${width};height:${height};`;
        frame.append(probe);
        const at = probe.getBoundingClientRect();
        return { x: at.left, y: at.top, width: at.width, height: at.height };
      });
      frame.remove();
      return {
        border: style.borderBottomWidth,
        title: row.querySelector(".k2-row-l1")!.textContent,
        level: row.getAttribute("aria-level"),
        height: Math.round(box.height),
        text: Math.round(text),
        verticals: segments
          .filter((one) => one.width === 1 && one.height > 0)
          .map((one) => [Math.round(one.x), Math.round(one.y), Math.round(one.y + one.height)]),
        elbows: segments
          .filter((one) => one.height === 1 && one.width > 1)
          .map((one) => [Math.round(one.x), Math.round(one.x + one.width)]),
      };
    }),
  );

for (const width of [1440, 390])
  for (const dark of [false, true])
    test(`at ${width}${dark ? " in dark" : ""} rows at levels draw a line per ancestor level and an elbow; the last child ends its line`, async () => {
      await withPage(width, dark, async (page) => {
        const rows = await lines(page);
        const by = (title: string) => rows.find((row) => row.title === title)!;
        const edge = width < 1024 ? 16 : 20;
        const column = (p: number) => edge + (p - 1) * 20 + 6;
        const mid = (row: { height: number }) => Math.round(row.height / 2);
        // a heading at the top level has no line; its levels keep aria-level for assistive technology
        expect(by("Überblick").verticals).toEqual([]);
        expect(by("Kosten").verticals).toEqual([]);
        expect(rows.map((row) => row.level)).toEqual(["1", "2", "3", "3", "2", "1", "2"]);
        // a child with a sibling after it: its parent's line runs through the row, the elbow at its middle
        const anlieferung = by("Anlieferung anmelden");
        expect(anlieferung.verticals).toEqual([[column(1), 0, anlieferung.height]]);
        expect(anlieferung.elbows).toEqual([[column(1), column(1) + 10]]);
        // a grandchild (here the open row, on its tint): the grandparent's line passes, its parent's runs on to its sibling
        const zeitfenster = by("Zeitfenster");
        expect(zeitfenster.verticals).toEqual([
          [column(1), 0, zeitfenster.height],
          [column(2), 0, zeitfenster.height],
        ]);
        // the last child of its level ends its parent's line at its elbow; the grandparent's line goes on
        const papiere = by("Papiere und Lieferschein");
        expect(papiere.verticals).toEqual([
          [column(1), 0, papiere.height],
          [column(2), 0, mid(papiere)],
        ]);
        // the last child of "Überblick" ends that line; nothing runs into "Kosten"
        const abholung = by("Abholung");
        expect(abholung.verticals).toEqual([[column(1), 0, mid(abholung)]]);
        // the last row ends its line at its elbow: no line runs past the list
        const pauschale = by("Pauschale je Palette");
        expect(pauschale.verticals).toEqual([[column(1), 0, mid(pauschale)]]);
        // no line and no elbow reaches the text
        for (const row of rows) for (const [, end] of row.elbows) expect(end).toBeLessThan(row.text);
        // an outline: the tree lines carry the structure, so rows part with no line and stand at an outline's height
        expect(rows.map((row) => row.border)).toEqual(rows.map(() => "0px"));
        expect(rows.map((row) => row.height)).toEqual(rows.map(() => 32));
        expect((await measureV2Layout(page)).problems).toEqual([]);
      });
    });

test("on a touch screen an outline's rows give a finger 44 px, and the lines follow", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 900 }, hasTouch: true, isMobile: true });
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    expect(await page.evaluate(() => matchMedia("(any-pointer: coarse)").matches)).toBe(true);
    const rows = await lines(page);
    expect(rows.map((row) => row.height)).toEqual(rows.map(() => 44));
    const papiere = rows.find((row) => row.title === "Papiere und Lieferschein")!;
    expect(papiere.verticals.at(-1)).toEqual([42, 0, 22]);
  } finally {
    await page.close();
  }
});
