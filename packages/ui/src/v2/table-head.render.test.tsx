import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import type { TableProps } from "./content";

// `Table head={false}` on the server: the column heads are gone for the eye, but each column still has its header cell
// with its name for assistive technology, and nothing in the head can sort or size. The browser's side:
// table-head.browser.test.ts.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-table-head-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Table } = await import("./index");
type Position = { name: string; amount: string };
const rows: Position[] = [
  { name: "Brass candlestick", amount: "120,00 €" },
  { name: "Oak chest", amount: "480,00 €" },
];
const markup = (props: TableProps<Position>) => renderToString(() => createComponent(Table<Position>, props));

test("without a head each column keeps its header cell and name, hidden from the eye", () => {
  const html = markup({
    label: "Positions",
    head: false,
    columns: [
      { title: "Article", cell: (row) => row.name, width: { min: 120, default: 240 } },
      { title: "Price", cell: (row) => row.amount, align: "end" },
    ],
    rows,
    menu: () => [],
  });
  const head = html.match(/<thead[^>]*>[\s\S]*<\/thead>/)?.[0] ?? "";
  expect(head).toContain("data-hidden");
  expect([...head.matchAll(/<th scope="col"[^>]*><span class="k2-hidden-text">([^<]*)<\/span><\/th>/g)].map((match) => match[1])).toEqual([
    "Article",
    "Price",
  ]);
  expect(head).not.toContain("k2-cgrip");
  expect(head).not.toContain("k2-th-sort");
});

test("with its head the table keeps its visible column names, grips and sorting", () => {
  const html = markup({
    label: "Positions",
    columns: [
      { title: "Article", cell: (row) => row.name, width: { min: 120, default: 240 } },
      { title: "Price", cell: (row) => row.amount, sort: { onSort: () => {} } },
    ],
    rows,
  });
  const head = html.match(/<thead[^>]*>[\s\S]*<\/thead>/)?.[0] ?? "";
  expect(head).not.toContain("data-hidden");
  expect(head).not.toContain("k2-hidden-text");
  expect(head).toContain("k2-cgrip");
  expect(head).toContain("k2-th-sort");
});

test("without a head nothing in it sorts, sizes or selects all rows, and the rows keep their boxes", () => {
  const html = markup({
    label: "Positions",
    head: false,
    columns: [
      { title: "Article", cell: (row) => row.name, width: { min: 120, default: 240 } },
      { title: "Price", cell: (row) => row.amount, sort: { onSort: () => {} } },
    ],
    sort: { column: 1, direction: "ascending" },
    rows,
    rowKey: (row) => row.name,
    select: { selected: [], onChange: () => {}, all: "All positions", row: (row) => row.name },
  });
  const head = html.match(/<thead[^>]*>[\s\S]*<\/thead>/)?.[0] ?? "";
  const body = html.match(/<tbody[^>]*>[\s\S]*<\/tbody>/)?.[0] ?? "";
  expect(head).not.toContain("k2-th-sort");
  expect(head).not.toContain("k2-cgrip");
  expect(head).not.toContain("<input");
  expect(head).not.toContain("arrow-up");
  expect([...body.matchAll(/<input[^>]*type="checkbox"/g)]).toHaveLength(rows.length);
});
