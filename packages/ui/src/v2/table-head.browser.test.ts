import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// `Table head={false}` in the browser: the first row starts the table with no line over it, the column names stay
// reachable as column headers, placeholders stand where the rows come, and the phone folds the rows as before. The
// server's side: table-head.render.test.tsx. `TABLE_HEAD_SHOTS=<dir>` keeps a light picture with and without the head.

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
const { TableWithoutHeadFixture } = await import("../../test/v2-table-without-head.fixture");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const shots = process.env.TABLE_HEAD_SHOTS;
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (page: Page, props: { head: boolean; loading?: boolean }) => {
  const markup = renderToString(() => createComponent(TableWithoutHeadFixture, props));
  await page.setContent(
    `<!doctype html><html lang="en"><head><style>${css}</style><style>html,body{margin:0;height:100%}.frame{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div class="frame">${markup}</div></body></html>`,
  );
  await settled(page);
};

/** Where the rows start and how high they are, in the form that shows: the table, or the phone's rows. */
const geometry = (page: Page) =>
  page.evaluate(() => {
    const table = document.querySelector<HTMLElement>(".k2-table-scroll");
    const tableShown = !!table && getComputedStyle(table).display !== "none";
    const place = tableShown ? table : document.querySelector<HTMLElement>(".k2-table-phone");
    if (!place) throw new Error("Missing the table's place");
    const rows = tableShown
      ? [...place.querySelectorAll<HTMLElement>("tbody > tr")]
      : [...place.querySelectorAll<HTMLElement>(".k2-row, .k2-skel")].filter((row) => !row.parentElement?.closest(".k2-row, .k2-skel"));
    const first = rows[0]?.querySelector<HTMLElement>("td") ?? rows[0];
    const head = place.querySelector<HTMLElement>("thead");
    return {
      tableShown,
      top: place.getBoundingClientRect().top,
      firstTop: rows[0]?.getBoundingClientRect().top ?? Number.NaN,
      heights: rows.map((row) => Math.round(row.getBoundingClientRect().height)),
      headHeight: tableShown && head ? head.getBoundingClientRect().height : 0,
      lineOver: first ? getComputedStyle(first).borderTopWidth : "",
    };
  });

for (const width of [1440, 390])
  for (const theme of ["light", "dark"] as const)
    test(`${width}, ${theme}: without its head the first row starts the table and loading moves nothing`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
      try {
        await open(page, { head: false, loading: true });
        const loading = await geometry(page);
        await open(page, { head: false });
        const loaded = await geometry(page);

        // the table on a wide screen, the phone's folded rows at 390, as with a head
        expect(loaded.tableShown).toBe(width === 1440);
        expect(loaded.headHeight).toBe(0);
        expect(loaded.firstTop).toBe(loaded.top);
        expect(loaded.lineOver).toBe("0px");
        expect(loaded.heights).toHaveLength(3);
        // the placeholders stand where the rows come, each as high as its row
        expect(loading.top).toBe(loaded.top);
        expect(loading.firstTop).toBe(loaded.firstTop);
        expect(loading.heights).toEqual(loaded.heights);

        if (loaded.tableShown) {
          // the column names stay for assistive technology, as column headers of the table
          const table = page.getByRole("table", { name: "Positions" });
          for (const name of ["Article", "Note", "Price"]) expect(await table.getByRole("columnheader", { name }).count()).toBe(1);
        }
        if (shots && theme === "light") {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({ path: join(shots, `table-without-head-${width}.png`) });
          await open(page, { head: true });
          await page.screenshot({ path: join(shots, `table-with-head-${width}.png`) });
        }
      } finally {
        await page.close();
      }
    });
