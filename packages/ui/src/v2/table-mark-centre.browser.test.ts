import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { shippedV2Css } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// Both table forms share one text line across columns, centred on the lead mark.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-table-mark-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

const { Table } = await import("./index");
const css = shippedV2Css(readFileSync(resolve(import.meta.dir, "v2.css"), "utf8"));

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Item = { id: string; name: string; place: string };
const rows: Item[] = [
  { id: "a", name: "Anna Berg", place: "Lager Nord" },
  { id: "b", name: "Ben Ott", place: "Lager Süd" },
];
const columns = (preview: boolean) => [
  {
    title: "Name",
    cell: (item: Item) => item.name,
    mark: () => ({ icon: "package", color: "#2a9d8f", ...(preview ? { kind: "PDF" } : {}) }),
  },
  { title: "Ort", cell: (item: Item) => item.place },
];

const table = (select: boolean, preview: boolean) =>
  renderToString(() =>
    createComponent(Table<Item>, {
      columns: columns(preview),
      rows,
      rowKey: (item) => item.id,
      ...(select ? { select: { selected: ["b"], onChange: () => {}, all: "Alle wählen", row: (item: Item) => item.name } } : {}),
    }),
  );

for (const preview of [false, true])
  for (const select of [false, true])
    test(`${preview ? 32 : 24} px mark, ${select ? "with" : "without"} a selection: the words beside a mark stand on its centre and on the other columns' line`, async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 500 } });
      const errors = pageErrors(page);
      try {
        await page.setContent(
          `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html,body{margin:0}</style></head><body class="k2-ui">${table(select, preview)}</body></html>`,
        );
        await settled(page);
        const found = await page.evaluate(() =>
          [...document.querySelectorAll(".k2-table tbody tr")].map((row) => {
            const mark = row.querySelector(".k2-cell-lead > .k2-mk")!.getBoundingClientRect();
            const words = row.querySelector(".k2-cell-lead .k2-cell-line")!.getBoundingClientRect();
            const other = [...row.querySelectorAll("td")].at(-1)!.querySelector(".k2-cell-line")!.getBoundingClientRect();
            const box = row.getBoundingClientRect();
            return {
              wordsToMark: words.top + words.height / 2 - (mark.top + mark.height / 2),
              wordsToOther: words.top + words.height / 2 - (other.top + other.height / 2),
              markToRow: mark.top + mark.height / 2 - (box.top + box.height / 2),
              mark: mark.height,
              row: box.height,
            };
          }),
        );
        expect(found).toHaveLength(rows.length);
        for (const row of found) {
          const label = JSON.stringify(found);
          expect(Math.abs(row.wordsToMark), label).toBeLessThanOrEqual(0.5);
          expect(Math.abs(row.wordsToOther), label).toBeLessThanOrEqual(0.5);
          // the mark stays where it stood, in the middle of its row, and the row keeps its height
          expect(Math.abs(row.markToRow), label).toBeLessThanOrEqual(1);
          expect(row.mark).toBe(preview ? 32 : 24);
          expect(row.row).toBe(44);
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });
