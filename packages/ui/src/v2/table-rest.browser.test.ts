import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-rest.client";
import { measureV2Layout } from "./testing";

// A name column that takes the rest of the row (test/v2-table-rest.client.tsx): the columns after it keep their widths
// at the end of the row, in a small table and in a large one with chosen rows; in a narrow window the table keeps
// every width together and scrolls sideways, so no column is squeezed below its width.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-table-rest.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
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

/** Per table: the widths of its head cells, its own width, its place's width and whether it scrolls. */
const tables = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("table.k2-table")].map((table) => {
      const place = table.closest<HTMLElement>(".k2-table-scroll")!;
      return {
        heads: [...table.querySelectorAll<HTMLElement>("thead th")].map((th) => Math.round(th.getBoundingClientRect().width)),
        table: Math.round(table.getBoundingClientRect().width),
        place: place.clientWidth,
        scrolls: place.scrollWidth > place.clientWidth + 1,
      };
    }),
  );

for (const width of [1440, 1024])
  test(`${width} px: the name takes the rest, and the columns after it keep their widths at the end`, async () => {
    await withPage(width, async (page) => {
      const [small, large] = await tables(page);
      // small: name, state 120, changed 140
      expect(small!.heads.slice(1)).toEqual([120, 140]);
      expect(small!.heads[0]).toBe(small!.place - 260);
      expect(small!.table).toBe(small!.place);
      expect(small!.scrolls).toBe(false);
      // large: box 44, name, state 120, changed 140
      expect(large!.heads[0]).toBe(44);
      expect(large!.heads.slice(2)).toEqual([120, 140]);
      expect(large!.heads[1]).toBe(large!.place - 304);
      expect(large!.scrolls).toBe(false);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  });

test("a window too narrow for every width keeps them and scrolls sideways", async () => {
  // a wide screen (no phone rules) whose workspace is narrow: 420 px leave the tables less than every width together
  await withPage(800, async (page) => {
    await page.evaluate(() => {
      const root = document.getElementById("root")!;
      root.style.right = "auto";
      root.style.width = "420px";
    });
    await settled(page);
    const [small, large] = await tables(page);
    // every width together: 200 + 120 + 140, and with the box 44 more
    expect(small!.table).toBe(460);
    expect(small!.heads).toEqual([200, 120, 140]);
    expect(small!.scrolls).toBe(true);
    expect(large!.table).toBe(504);
    expect(large!.scrolls).toBe(true);
  });
});

// A small table without `rest`: its last column takes the rest of the row, never less than its own width. Where the
// widths before it leave less, the table keeps them all and scrolls sideways; before, the last column (a menu of 56 px,
// Pulse's targets at 1024) was squeezed to 0 px and its menu could not be reached.
test("a small table's last column keeps its own width where the columns before it leave less, and the table scrolls", async () => {
  await withPage(800, async (page) => {
    await page.evaluate(() => {
      const root = document.getElementById("root")!;
      root.style.right = "auto";
      root.style.width = "420px";
    });
    await settled(page);
    const actions = (await tables(page))[2]!;
    // every width together: 280 + 130 + 56
    expect([actions.heads, actions.table, actions.scrolls]).toEqual([[280, 130, 56], 466, true]);
    expect((await measureV2Layout(page)).problems.filter((problem) => problem.includes("has no room"))).toEqual([]);
  });
  // with room the last column takes the rest of the row
  await withPage(1440, async (page) => {
    const actions = (await tables(page))[2]!;
    expect([actions.heads.slice(0, 2), actions.heads[2]! >= 56, actions.scrolls]).toEqual([[280, 130], true, false]);
  });
});
