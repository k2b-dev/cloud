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

test("a table without a head allows no sorting, kept widths or selection", () => {
  const columns = [{ title: "Article", cell: (row: Position) => row.name }];
  const allowed: TableProps<Position>[] = [{ head: false, columns, rows }];
  const refused: TableProps<Position>[] = [
    // @ts-expect-error a column without a head cannot be pressed to sort
    { head: false, columns: [{ title: "Article", cell: (row) => row.name, sort: { onSort: () => {} } }], rows },
    // @ts-expect-error nothing shows which column is sorted
    { head: false, columns, rows, sort: { column: 0, direction: "ascending" } },
    // @ts-expect-error no grip sizes a column, so no width is kept
    { head: false, columns, rows, persist: { key: "positions" } },
    // @ts-expect-error no box in the head selects all rows
    {
      head: false,
      columns,
      rows,
      rowKey: (row: Position) => row.name,
      select: { selected: [], onChange: () => {}, all: "All", row: (row: Position) => row.name },
    },
  ];
  expect(allowed.length + refused.length).toBe(5);
});
