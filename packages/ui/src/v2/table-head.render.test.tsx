import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import type { TableProps } from "./content";
import { defineListQuery } from "./list-query";

// `Table head={false}` on the server: the column heads are gone for the eye, but each column still has its header cell
// with its name for assistive technology, and nothing in the head can sort or size. The browser's side:
// table-head.browser.test.ts.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-table-head-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Table, tableOrder } = await import("./index");
type Position = { name: string; amount: string };
const rows: Position[] = [
  { name: "Brass candlestick", amount: "120,00 €" },
  { name: "Oak chest", amount: "480,00 €" },
];
const markup = (props: TableProps<Position>) => renderToString(() => createComponent(Table<Position>, props));

test("action and selection columns keep their names even without a visible header", () => {
  const html = markup({
    label: "Positions",
    head: false,
    columns: [{ title: "Article", cell: (row) => row.name }],
    rows,
    rowKey: (row) => row.name,
    select: { selected: [], onChange: () => {}, all: "All articles", row: (row) => row.name },
    rowAction: (row) => ({ icon: "info-circle", label: row.name, onClick: () => {} }),
  });
  expect(html).toMatch(/<th [^>]*data-row-action[^>]*><span class="k2-hidden-text">Actions<\/span>/);
  expect(html).toMatch(/<th [^>]*data-select[^>]*><span class="k2-hidden-text">All articles<\/span>/);
});

test("an editor needs a keyed row and a unique stable column, including repeated references", () => {
  const column = {
    id: "article",
    title: "Article",
    cell: (row: Position) => row.name,
    editor: { input: "text" as const, value: (row: Position) => row.name, save: async () => {} },
  };
  const table = { label: "Positions", rows, columns: [column] };
  const keyed = { ...table, rowKey: (row: Position) => row.name };
  expect(() => markup(table)).toThrow(/rowKey/);
  expect(() => markup({ ...keyed, columns: [column, column] })).toThrow(/unique/);
  expect(() => markup({ ...keyed, columns: [{ ...column, id: "" }] })).toThrow(/stable/);
  // An application can assemble a column from a wider existing object. Check its actual properties too.
  const computed = { ...column, readOnlyReason: "Calculated" };
  expect(() => markup({ ...keyed, columns: [computed] })).toThrow(/readOnlyReason/);
  const html = markup(keyed);
  expect(html).toContain('data-edit-column="article"');
  expect(html).toContain('aria-label="Edit Article, Brass candlestick"');
  expect(html).not.toContain("k2-table-edit");
});

test("a blank read-only reason still locks a field, a row or a whole column on the server", () => {
  const html = markup({
    label: "Positions",
    rows,
    rowKey: (row) => row.name,
    readOnlyReason: (row) => (row === rows[1] ? "  " : undefined),
    columns: [
      {
        id: "article",
        title: "Article",
        cell: (row) => row.name,
        editor: {
          input: "text",
          value: (row) => row.name,
          readOnlyReason: (row) => (row === rows[0] ? "" : undefined),
          save: async () => {},
        },
      },
      { title: "Amount", cell: (row) => row.amount, readOnlyReason: "" },
    ],
  });
  expect(html).not.toContain('class="k2-cell-edit"');
  expect(html.match(/class="k2-cell-lock"/g)).toHaveLength(3);
  expect(html.match(/aria-description="Read only"/g)).toHaveLength(3);
});

test("a read-only schema can still explain why a particular row is locked", () => {
  const html = markup({
    label: "Positions",
    rows,
    rowKey: (row) => row.name,
    readOnlyReason: (row) => (row === rows[0] ? "Order complete" : undefined),
    columns: [
      { title: "Article", cell: (row) => row.name },
      { title: "Amount", cell: (row) => row.amount },
    ],
  });
  expect(html.match(/class="k2-cell-lock"/g)).toHaveLength(1);
  expect(html).toContain('aria-description="Order complete"');
  expect(html).not.toContain('class="k2-cell-edit"');
  expect(html).not.toContain("k2-table-edit");
});

test("scaled fields reject an invalid schema and distinguish an unrepresentable source from an empty amount", () => {
  const render = (value: number | null, scale = 2) =>
    markup({
      label: "Positions",
      rows,
      rowKey: (row) => row.name,
      columns: [
        {
          id: "amount",
          title: "Amount",
          cell: (row) => row.amount,
          editor: { input: "number", nullable: true, scale, value: () => value, save: async () => {} },
        },
      ],
    });
  for (const scale of [-1, 1.5, 101, Infinity, NaN]) expect(() => render(1, scale)).toThrow(/scale/);
  expect(render(null)).toContain("Edit Amount, Empty");
  expect(render(Number.MAX_SAFE_INTEGER)).toContain("Edit Amount, 90,071,992,547,409.91");
  for (const value of [1.25, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    const html = render(value);
    expect(html).toContain("The stored number cannot be edited exactly.");
    expect(html).not.toContain("Edit Amount,");
  }
});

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
  expect(head.match(/ti-arrows-sort/g)).toHaveLength(1);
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

const query = defineListQuery({
  key: "documents",
  fields: {},
  search: { label: "Search" },
  group: { month: { label: "Month" } },
  sort: {
    options: {
      name: { label: "Name" },
      gross: { label: "Gross", directions: ["desc", "asc"] },
      number: { label: "Number", directions: ["asc"] },
    },
    default: { field: "name", direction: "asc" },
  },
});

test("one declaration supplies the current head and the next allowed sort including after a column is hidden", () => {
  let state = query.parse("?q=Peter&group=month").state;
  const order = tableOrder({
    query,
    state: () => state,
    onChange: (next) => {
      state = next;
    },
  });
  const name = order.by("name"),
    amount = order.by("gross"),
    number = order.by("number");
  const first = { title: "Name", sort: name, cell: () => "" };
  const second = { title: "Amount", sort: amount, cell: () => "" };
  const markup = (hidden = false) =>
    renderToString(() => createComponent(Table, { columns: hidden ? [second] : [first, second], rows: [] }));
  expect(markup()).toContain('aria-sort="ascending"');
  amount?.onSort?.();
  expect(state.sort).toEqual({ field: "gross", direction: "desc" });
  expect(state.search).toBe("Peter");
  expect(state.group).toBe("month");
  expect(markup(true).match(/aria-sort=/g)).toHaveLength(1);
  expect(markup(true)).toContain('aria-sort="descending"');
  amount?.onSort?.();
  expect(amount?.direction).toBe("ascending");
  number?.onSort?.();
  expect(number?.disabled).toBeTrue();
  expect(number?.direction).toBe("ascending");
  name?.onSort?.();
  expect(number?.disabled).toBeFalse();
});

test("repeat presses follow the latest request while only the confirmed order describes the rows", () => {
  let state = query.parse("?q=Peter&group=month").state;
  let request: typeof state | undefined;
  const options = { query, state: () => state, pending: () => request?.sort };
  const order = tableOrder({ ...options, onChange: (next) => (request = next) });
  const links = tableOrder({ ...options, href: (next) => "/documents?" + query.serialize(next) });
  const amount = order.by("gross")!;
  const number = order.by("number")!;
  const link = links.by("gross")!;
  const columns = [
    { title: "Name", sort: order.by("name"), cell: () => "" },
    { title: "Gross", sort: link, cell: () => "" },
  ];
  amount.onSort?.();
  expect(amount.direction).toBeUndefined();
  expect(amount.pending).toBe("descending");
  expect(link.pending).toBe("descending");
  expect(link.href).toContain("gross.asc");
  expect(request).toMatchObject({ search: "Peter", group: "month" });
  const html = markup({ columns, rows });
  expect(html.match(/aria-sort=/g)).toHaveLength(1);
  expect(html).toContain('aria-sort="ascending"');
  expect(html.match(/aria-busy="true"/g)).toHaveLength(1);
  expect(html).toMatch(/<a [^>]*aria-busy="true"/);
  expect(html).not.toContain("data-sorting");
  amount.onSort?.();
  expect(amount.pending).toBe("ascending");
  expect(link.href).toContain("gross.desc");
  number.onSort?.();
  expect(amount.pending).toBeUndefined();
  expect(number.pending).toBe("ascending");
  expect(number.disabled).toBeFalse();
  state = request!;
  request = undefined;
  expect(number.direction).toBe("ascending");
  expect(number.disabled).toBeTrue();
  amount.onSort?.();
  expect(number.disabled).toBeFalse();
  request = undefined;
  expect(number.disabled).toBeTrue();
  expect(markup({ columns, rows })).not.toContain('aria-busy="true"');
});

test("a server-rendered head has a real URL and its destination follows the same current state", () => {
  let state = query.reset();
  const order = tableOrder({ query, state: () => state, href: (next) => "/documents?" + query.serialize(next) });
  const sort = order.by("gross")!;
  const markup = () => renderToString(() => createComponent(Table, { columns: [{ title: "Gross", sort, cell: () => "" }], rows: [] }));
  expect(markup()).toContain('href="/documents?');
  expect(sort.onNavigate).toBeUndefined();
  expect(sort.href).toContain("desc");
  state = query.set(state, "sort", { field: "gross", direction: "desc" })!;
  expect(sort.href).toContain("asc");
  expect(markup()).toContain('aria-sort="descending"');
  const fixed = defineListQuery({ key: "fixed", fields: {}, sort: { fixed: { field: "due", direction: "desc", label: "Due date" } } });
  expect(tableOrder({ query: fixed, state: fixed.reset, href: () => "/" }).by("due")).toBeUndefined();
});

test("history tracks the table viewport only when given its own key", () => {
  const props: TableProps<Position> = { rows, columns: [{ title: "Article", cell: (row) => row.name }] };
  expect(markup(props)).not.toContain("data-scroll-preserve");
  const html = markup({ ...props, sticky: true, scrollKey: "orders-rows" });
  expect(html.match(/<div class="k2-table-scroll"[^>]*>/)?.[0]).toContain('data-scroll-preserve="orders-rows"');
});
