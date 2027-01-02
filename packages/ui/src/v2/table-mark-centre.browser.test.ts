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

const { Button, Check, Input, Select, Table, Text } = await import("./index");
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

test("a switch or checkbox with a hidden label shares the text line without clipping its focus ring", async () => {
  const page = await browser.newPage({ viewport: { width: 900, height: 500 } });
  try {
    const markup = renderToString(() =>
      createComponent(Table<Item>, {
        rows,
        columns: [
          ...columns(false),
          {
            title: "Anmelden",
            width: { fixed: 90 },
            cell: (item) =>
              createComponent(Check, { label: item.name, labelHidden: true, switch: item.id === "a", checked: item.id === "a" }),
          },
        ],
      }),
    );
    await page.setContent(`<!doctype html><style>${css}</style><body class="k2-ui">${markup}</body>`);
    await settled(page);
    for (const field of [page.getByRole("switch", { name: "Anna Berg" }), page.getByRole("checkbox", { name: "Ben Ott" })]) {
      const before = await field.boundingBox();
      await field.focus();
      await settled(page);
      const found = await field.evaluate((input) => {
        const row = input.closest("tr")!;
        const box = row.getBoundingClientRect();
        const mark = input.nextElementSibling!;
        const face = mark.getBoundingClientRect();
        const clip = input.closest(".k2-cell-line")!.getBoundingClientRect();
        const title = row.querySelector(".k2-cell-lead .k2-cell-line")!.getBoundingClientRect();
        return {
          height: box.height,
          centre: face.top + face.height / 2 - (box.top + box.height / 2),
          line: face.top + face.height / 2 - (title.top + title.height / 2),
          ring: getComputedStyle(mark).boxShadow,
          room: Math.min(face.left - clip.left, clip.right - face.right),
        };
      });
      expect(found.height).toBe(44);
      expect(Math.abs(found.centre)).toBeLessThanOrEqual(1);
      expect(Math.abs(found.line)).toBeLessThanOrEqual(0.5);
      expect(found.ring).not.toBe("none");
      expect(found.room).toBeGreaterThanOrEqual(3);
      expect(await field.boundingBox()).toEqual(before);
    }
  } finally {
    await page.close();
  }
});

for (const width of [1280, 390])
  test(`${width} px: sized cells show the whole focus ring without shifting short or cut row and text links`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 500 } });
    try {
      const entries = [rows[0]!, { id: "c", name: "Long name ".repeat(30), place: "Bremen" }];
      const markup = renderToString(() => [
        createComponent(Table<Item>, {
          rows: entries,
          open: (item) => ({ href: `#${item.id}` }),
          columns: [
            { ...columns(false)[0]!, width: { fixed: 200 } },
            { title: "Ort", cell: (item) => item.place },
          ],
        }),
        createComponent(Table<Item>, {
          rows: entries,
          columns: [
            {
              title: "Name",
              width: { fixed: 200 },
              cell: (item) => createComponent(Text, { href: `#user-${item.id}`, children: item.name }),
            },
            { title: "Ort", cell: (item) => item.place },
          ],
        }),
      ]);
      await page.setContent(`<!doctype html><style>${css}</style><body class="k2-ui">${markup}</body>`);
      await settled(page);
      const links = page.getByRole("link");
      expect(await links.count()).toBe(4);
      for (const link of await links.all()) {
        const position = () =>
          link.evaluate((element) => {
            const range = document.createRange();
            range.selectNodeContents(element);
            const text = range.getBoundingClientRect();
            const row = element.closest("tr")!.getBoundingClientRect();
            return [text.left, text.top, row.height];
          });
        const before = await position();
        await link.focus();
        await settled(page);
        const room = await link.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const clip = element.closest(".k2-cell-line")!.getBoundingClientRect();
          const style = getComputedStyle(element);
          return {
            ring: Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset),
            space: Math.min(box.left - clip.left, clip.right - box.right),
          };
        });
        expect(room.ring).toBeGreaterThan(0);
        expect(room.space).toBeGreaterThanOrEqual(room.ring - 0.5);
        expect(await position()).toEqual(before);
      }
    } finally {
      await page.close();
    }
  });

test("sized cells leave room for fields and wrapped buttons to show their focus rings", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 500 } });
  try {
    const markup = renderToString(() =>
      createComponent(Table<Item>, {
        rows,
        columns: [
          {
            ...columns(false)[0]!,
            width: { fixed: 180 },
            cell: (item) =>
              item.id === "a"
                ? createComponent(Input, { label: "Name", value: item.name })
                : createComponent(Button, { children: item.name }),
          },
          {
            title: "Ort",
            cell: (item) =>
              item.id === "a"
                ? createComponent(Select, { label: "Ort", options: [item.place], value: item.place })
                : createComponent(Text, { children: createComponent(Button, { children: item.place }) }),
          },
        ],
      }),
    );
    await page.setContent(`<!doctype html><style>${css}</style><body class="k2-ui">${markup}</body>`);
    await settled(page);
    for (const control of [
      page.getByRole("textbox"),
      page.getByRole("combobox"),
      page.getByRole("button", { name: rows[1]!.name }),
      page.getByRole("button", { name: rows[1]!.place }),
    ]) {
      const position = () =>
        control.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const cell = element.closest("td")!.getBoundingClientRect();
          return [box.left - cell.left, box.top - cell.top, box.width, box.height, cell.height];
        });
      const before = await position();
      await control.focus();
      await settled(page);
      const ring = await control.evaluate((element) => {
        const face = element.closest(".k2-input") ?? element;
        const box = face.getBoundingClientRect();
        const clip = face.closest(".k2-cell-line")!.getBoundingClientRect();
        return { shadow: getComputedStyle(face).boxShadow, space: Math.min(box.left - clip.left, clip.right - box.right) };
      });
      expect(ring.shadow).toContain("3px");
      expect(ring.space).toBeGreaterThanOrEqual(3);
      expect(await position()).toEqual(before);
      await control.blur();
      await settled(page);
      expect(await position()).toEqual(before);
    }
  } finally {
    await page.close();
  }
});
