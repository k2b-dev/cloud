import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-fit.client";

// #6117: a Table with a phone form took its rows only below 480 px of its pane. Between 480 px and the width of its
// columns it scrolled sideways and cut its last columns, which no check of the page's width saw. Six columns of 864 px
// now take the rows in a 768 px pane, in the server's first picture and after hydration alike, and stay a table at
// 1440 px. The server's side: table-fit.render.test.tsx. `TABLE_FIT_SHOTS=<dir>` keeps a light picture per width.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";
const shots = process.env.TABLE_FIT_SHOTS;

let browser: Browser;
let client: string;
let server: { html: string; script: string };
beforeAll(async () => {
  const serverFile = resolve(mkdtempSync(resolve(tmpdir(), "k2-table-fit-")), "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-table-fit.server.tsx", "ssr"));
  const [{ render }, bundled, launched] = await Promise.all([
    import(serverFile) as Promise<{ render: () => { html: string; script: string } }>,
    bundleV2Entry("v2-table-fit.client.tsx", "dom"),
    launchBrowser(),
  ]);
  server = render();
  [client, browser] = [bundled, launched];
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** Which form shows, how wide its pane is, whether anything scrolls sideways, and where the shown form stands. */
const read = (page: Page) =>
  page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>(".k2-pane");
    const table = document.querySelector<HTMLElement>(".k2-table-scroll");
    const phone = document.querySelector<HTMLElement>(".k2-table-phone");
    if (!pane || !table || !phone) throw new Error("Missing the pane, the table or its phone form");
    const tableShown = getComputedStyle(table).display !== "none";
    const shown = tableShown ? table : phone;
    const box = shown.getBoundingClientRect();
    // every column head inside the table's visible width: none is cut at its end
    const visible = table.getBoundingClientRect();
    const cut = tableShown
      ? [...table.querySelectorAll<HTMLElement>("thead th")].filter((head) => head.getBoundingClientRect().right > visible.right + 0.5)
          .length
      : 0;
    return {
      paneWidth: Math.round(pane.getBoundingClientRect().width),
      tableShown,
      phoneShown: getComputedStyle(phone).display !== "none",
      phoneRows: [...phone.querySelectorAll(".k2-row")].filter((row) => row.getClientRects().length > 0).length,
      sideways: shown.scrollWidth - shown.clientWidth,
      pageSideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      cut,
      place: [Math.round(box.top), Math.round(box.left), Math.round(box.width), Math.round(box.height)],
    };
  });

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: "light" });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8">${server.script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
    );
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const hydrate = async (page: Page) => {
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__k2Mounted === true);
  await settled(page);
};

for (const [width, rows] of [
  [1440, false],
  [768, true],
  [390, true],
] as const)
  test(`${width}: six columns ${rows ? "take the rows" : "stay a table"}, nothing scrolls sideways, and hydration moves nothing`, async () => {
    await withPage(width, async (page) => {
      const first = await read(page);
      // the server's first picture, taken before the checks, so a failing run keeps it too
      if (shots) {
        const directory = join(shots, browserName);
        mkdirSync(directory, { recursive: true });
        await page.screenshot({ path: join(directory, `table-fit-${width}.png`) });
      }
      // the pane fills the window but its edge line: about 768 px, still less than the 864 px of the columns
      if (width === 768) expect(first.paneWidth).toBeGreaterThan(760);
      expect({ tableShown: first.tableShown, phoneShown: first.phoneShown }).toEqual({ tableShown: !rows, phoneShown: rows });
      if (rows) expect(first.phoneRows).toBe(3);
      expect(first.sideways).toBeLessThanOrEqual(0);
      expect(first.pageSideways).toBeLessThanOrEqual(0);
      expect(first.cut).toBe(0);

      await hydrate(page);
      expect(await read(page)).toEqual(first);
    });
  });

test("a window that narrows from 1440 to 768 px takes the rows, and widening brings the table back", async () => {
  await withPage(1440, async (page) => {
    await hydrate(page);
    expect((await read(page)).tableShown).toBe(true);
    await page.setViewportSize({ width: 768, height: 900 });
    await settled(page);
    const narrow = await read(page);
    expect({ tableShown: narrow.tableShown, phoneRows: narrow.phoneRows, sideways: narrow.sideways }).toEqual({
      tableShown: false,
      phoneRows: 3,
      sideways: 0,
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await settled(page);
    expect((await read(page)).tableShown).toBe(true);
  });
});
