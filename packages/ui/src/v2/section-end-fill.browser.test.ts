import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import { shippedV2Css } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// The rows that end a section own its end: the fill of the last row (open, chosen) runs on to the section's line, as a
// notice's tint does, also where the list or table stands in an island (the shipped sheet looks through it). Without a fill
// nothing moves: the row, its words and the line keep their places.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-section-end-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { List, Row, Section, Table } = await import("./index");
const css = shippedV2Css(readFileSync(resolve(import.meta.dir, "v2.css"), "utf8"));

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Item = { id: string; name: string; place: string };
const items: Item[] = [
  { id: "a", name: "Anna Berg", place: "Lager Nord" },
  { id: "b", name: "Ben Ott", place: "Lager Süd" },
  { id: "c", name: "Carla Fink", place: "Werkstatt" },
];
const columns = [
  { title: "Name", cell: (item: Item) => item.name },
  { title: "Ort", cell: (item: Item) => item.place },
];

const content = (kind: string, filled: boolean): (() => JSX.Element) => {
  const last = filled ? "c" : undefined;
  if (kind === "list")
    return () =>
      createComponent(List, {
        get children() {
          return items.map((item) => createComponent(Row, { lines: [item.name], current: item.id === last }));
        },
      });
  if (kind === "table") return () => createComponent(Table<Item>, { columns, rows: items, rowKey: (item) => item.id, current: last });
  return () =>
    createComponent(Table<Item>, {
      columns,
      rows: items,
      rowKey: (item) => item.id,
      select: { selected: last ? [last] : [], onChange: () => {}, all: "Alle wählen", row: (item) => item.name },
    });
};

const wrappers = {
  direct: (inner: string) => inner,
  island: (inner: string) => `<solid-island data-id="i1">${inner}</solid-island>`,
};

const markup = (kind: string, wrapper: keyof typeof wrappers, filled: boolean) => {
  const inner = renderToString(content(kind, filled));
  const section = renderToString(() => createComponent(Section, { title: "Zuletzt", children: "@@" }));
  return section.replace("@@", wrappers[wrapper](inner));
};

for (const width of [1440, 390])
  for (const kind of ["list", "table", "grid"])
    for (const wrapper of ["direct", "island"] as const)
      test(`${width} px, ${kind}, ${wrapper}: the last row's fill meets the section's line, and nothing moves`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 700 } });
        const errors = pageErrors(page);
        try {
          const measure = async (filled: boolean) => {
            await page.setContent(
              `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>solid-client,solid-island{display:contents}html,body{margin:0}body{background:var(--k2-surface)}</style></head><body class="k2-ui">${markup(kind, wrapper, filled)}<p>Danach</p></body></html>`,
            );
            await settled(page);
            const png = (await page.screenshot()).toString("base64");
            return page.evaluate(async (png) => {
              const image = new Image();
              image.src = `data:image/png;base64,${png}`;
              await image.decode();
              const canvas = document.createElement("canvas");
              canvas.width = image.width;
              canvas.height = image.height;
              const pixels = canvas.getContext("2d")!;
              pixels.drawImage(image, 0, 0);
              const at = (x: number, y: number) => [...pixels.getImageData(Math.round(x), Math.round(y), 1, 1).data].slice(0, 3).join(",");
              const section = document.querySelector(".k2-sec")!.getBoundingClientRect();
              const line = section.bottom - Number.parseFloat(getComputedStyle(document.querySelector(".k2-sec")!).borderBottomWidth);
              // the last row that shows: a list row, or a table row in the large form or in its phone form
              const rows = [...document.querySelectorAll<HTMLElement>(".k2-sec .k2-row, .k2-sec tbody > tr")].filter(
                (row) => row.getClientRects().length > 0,
              );
              const last = rows.at(-1)!.getBoundingClientRect();
              const words = [...document.querySelectorAll<HTMLElement>(".k2-sec :is(.k2-row-title, td)")]
                .filter((element) => element.getClientRects().length > 0)
                .at(-1)!
                .getBoundingClientRect();
              // beside the middle, where a table of two columns has its line
              const x = section.left + section.width / 2 - 8;
              return {
                section: [section.top, section.height],
                last: [last.top, last.height],
                words: [words.top, words.height],
                line,
                gap: Math.round(line - last.bottom),
                inRow: at(x, last.bottom - 3),
                aboveLine: at(x, line - 1),
                surface: at(x, section.top + 2),
                lineInk: at(x, line),
              };
            }, png);
          };
          const plain = await measure(false);
          const filled = await measure(true);
          const label = JSON.stringify({ plain, filled });
          // the row has a fill of its own, and it runs on to the line: no strip of the surface above the line
          expect(filled.inRow, label).not.toBe(filled.surface);
          expect(filled.aboveLine, label).toBe(filled.inRow);
          // without a fill the space above the line stays the surface's
          expect(plain.aboveLine, label).toBe(plain.surface);
          // the line stays the section's, drawn once over the fill's end
          expect(filled.lineInk, label).toBe(plain.lineInk);
          expect(plain.lineInk, label).not.toBe(plain.surface);
          // nothing moves: the section, the last row, its words and the line stand where they stood
          expect(filled.section, label).toEqual(plain.section);
          expect(filled.last, label).toEqual(plain.last);
          expect(filled.words, label).toEqual(plain.words);
          expect(filled.line, label).toBe(plain.line);
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      });

test("a row that the way to all follows does not end the section: its fill stays its own", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 700 } });
  try {
    const markup = renderToString(() =>
      createComponent(Section, {
        title: "Zuletzt",
        more: { label: "Alle", href: "/alle" },
        get children() {
          return content("list", true)();
        },
      }),
    );
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html,body{margin:0}</style></head><body class="k2-ui">${markup}</body></html>`,
    );
    await settled(page);
    const found = await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>(".k2-row[data-current]")!;
      return { position: getComputedStyle(row).position, after: getComputedStyle(row, "::after").content };
    });
    expect(found).toEqual({ position: "static", after: "none" });
  } finally {
    await page.close();
  }
});

for (const width of [390, 1440])
  test(`${width} px: only visible neighbours get a section or row divider`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    try {
      await page.setContent(`<!doctype html><meta charset="utf-8"><style>${css}solid-island{display:contents}</style><body class="k2-ui"><aside>
    ${markup("list", "direct", false)}
    <solid-island data-id="i2">${markup("table", "direct", false)}</solid-island>
    <div hidden></div></aside>
    <main>${renderToString(content("list", false))}${renderToString(content("table", false))}</main>`);
      await settled(page);
      const widths = () =>
        page.evaluate(() => {
          const visible = (selector: string) =>
            [...document.querySelectorAll<HTMLElement>(selector)]
              .filter((el) => el.getBoundingClientRect().height > 0)
              .map((el) => getComputedStyle(el).borderBottomWidth);
          return {
            sections: visible(".k2-sec"),
            rows: visible("main > .k2-list > .k2-row"),
            cells: visible("main .k2-table tbody > tr > td:first-child"),
          };
        });
      const first = await widths();
      expect(first.sections).toEqual(["1px", "0px"]);
      expect(first.rows).toEqual(["1px", "1px", "0px"]);
      if (width > 1023) expect(first.cells).toEqual(["1px", "1px", "0px"]);
      await page.evaluate(() => {
        for (const element of document.querySelectorAll<HTMLElement>(".k2-list > .k2-row:last-child,tbody > tr:last-child"))
          element.hidden = true;
      });
      await settled(page);
      const hidden = await widths();
      expect(hidden.rows).toEqual(["1px", "0px"]);
      if (width > 1023) expect(hidden.cells).toEqual(["1px", "0px"]);
    } finally {
      await page.close();
    }
  });

for (const width of [390, 1440])
  test(`${width} px: a run's time and Details have one vertical centre`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 600 } });
    try {
      const row = renderToString(() =>
        createComponent(Row, {
          lines: ["Quarterly review", "Learned a preference"],
          time: "16.12.2026, 12:31",
          action: { label: "Details", onClick: () => {} },
        }),
      );
      await page.setContent(`<!doctype html><meta charset="utf-8"><style>${css}</style><body class="k2-ui">${row}`);
      await settled(page);
      const gap = await page.evaluate(() => {
        const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        const time = rect(".k2-row-time");
        const action = rect(".k2-row-end button");
        return {
          center: Math.abs(time.top + time.height / 2 - action.top - action.height / 2),
          space: time.left - rect(".k2-row-l2").right,
        };
      });
      expect(gap.center).toBeLessThanOrEqual(1);
      expect(gap.space).toBeGreaterThanOrEqual(0);
    } finally {
      await page.close();
    }
  });
