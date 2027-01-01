import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import type { Column, TableProps } from "./content";

// #6117 on the server: a Table with a phone form whose declared columns need more than 480 px sends one rule that
// takes the phone form in a pane narrower than those columns, so the first picture is already right. The browser's
// side: table-fit.browser.test.ts.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-table-fit-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { createTableLayout, Table } = await import("./index");
type Order = { id: string; customer: string; subject: string; amount: string };
const rows: Order[] = [{ id: "o1", customer: "Northwind Traders", subject: "Spring catalogue", amount: "1.240,00 €" }];
const columns: Column<Order>[] = [
  { title: "Customer", cell: (row) => row.customer, rest: true, width: { min: 180, default: 220 } },
  { title: "Subject", cell: (row) => row.subject, width: { min: 160, default: 240 } },
  { title: "Due", cell: () => "12.03.2027", width: { fixed: 120 } },
  { title: "State", cell: () => "Open", width: { fixed: 120 } },
  { title: "Amount", cell: (row) => row.amount, align: "end", width: { fixed: 120 } },
];
const base: TableProps<Order> = {
  label: "Orders",
  rows,
  rowKey: (row) => row.id,
  columns,
  menu: () => [{ label: "Open", onClick: () => undefined }],
  phone: (row) => ({ lines: [row.customer, row.subject] }),
};
const markup = (props: TableProps<Order>) => renderToString(() => createComponent(Table<Order>, props));
const fitIds = (html: string) => [...html.matchAll(/\sdata-k2-fit="([^"]+)"/g)].map((match) => match[1]);

test("the declared widths and the rows' … make the rule, and the table and its phone form carry its key", () => {
  const html = markup(base);
  const [scroll, phone] = fitIds(html);
  expect(fitIds(html)).toHaveLength(2);
  expect(phone).toBe(scroll);
  // 220 + 240 + 3 × 120 + 44 for the "…"
  expect(html).toContain("@container k2-pane (width < 864px)");
  expect(html).toContain(`.k2-table-scroll:where([data-k2-fit="${scroll}"]):has(+ .k2-table-phone) { display: none; }`);
  expect(html).toContain(`.k2-table-phone[data-k2-fit="${scroll}"] { display: flex;`);
  // the rule stands inside the table's scroller, after the table, so no `:last-child` of the column counts it
  expect(html).toMatch(/<\/table><style data-k2-rule[^>]*>[^]*?<\/style><\/div><div class="k2-table-phone"/);
});

test("a column without a width adds nothing to the rule: it gets narrower before the table turns into rows", () => {
  const open = columns.map(({ width, ...column }) => (column.title === "Subject" ? column : { ...column, width }));
  // 220 + 3 × 120 + 44 for the "…"
  expect(markup({ ...base, columns: open })).toContain("@container k2-pane (width < 624px)");
});

test("a personal layout switches to phone rows at the same width, regardless of saved widths", () => {
  const layout = createTableLayout<Order>({
    key: "orders",
    initial: { widths: { subject: 600 } },
    columns: columns.map((column) => ({ ...column, id: column.title.toLowerCase() })),
  });
  const html = markup({ ...base, columns: layout });
  expect(html).toContain("600px");
  expect(html).toContain("@container k2-pane (width < 660px)");
  layout.resize(new Map([["subject", 400]]));
  expect(markup({ ...base, columns: layout })).toContain("@container k2-pane (width < 660px)");
});

test("no rule without a phone form, for a large table, for columns without widths, or within 480 px", () => {
  const { phone: _phone, ...withoutPhone } = base;
  expect(markup(withoutPhone as TableProps<Order>)).not.toContain("data-k2-fit");
  expect(markup({ ...base, sticky: true })).not.toContain("data-k2-fit");
  expect(markup({ ...base, columns: columns.map(({ width: _width, ...column }) => column) })).not.toContain("data-k2-fit");
  const narrow = markup({ ...base, columns: columns.slice(0, 2), menu: undefined });
  expect(narrow).not.toContain("data-k2-fit");
  expect(narrow).not.toContain("<style");
});

// The table's own rule copies the closing lines of the 480 px block. A selector changed in only one of the two draws a
// second line under the tabs of every table that has its own width.
test("the rule draws the closing lines of v2.css, with the same selectors", () => {
  const sheet = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8").replace(/\/\*[^]*?\*\//g, "");
  const lines = [...sheet.matchAll(/([^{}]+)\{\s*border-bottom: var\(--k2-hairline\);\s*\}/g)]
    .map((rule) => rule[1]!.trim().replace(/\s+/g, " "))
    .filter((selectors) => selectors.includes(".k2-table-scroll:where([data-phone])"));
  expect(lines).toHaveLength(3);
  const html = markup(base);
  const own = lines.join(", ").replaceAll("[data-phone]", `[data-k2-fit="${fitIds(html)[0]}"]`);
  expect(html).toContain(`(width < 864px) { ${own} { border-bottom: var(--k2-hairline); }`);
});
