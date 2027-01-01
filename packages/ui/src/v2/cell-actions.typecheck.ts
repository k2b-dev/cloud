import type { ActionsColumn, CellAction, Column, ColumnMenuProps, LayoutColumn, TableColumn, TableLayout, TableProps } from "./index";
import { createTableLayout } from "./index";

type Order = { id: string; name: string; approved?: string };
const run = () => undefined;
const name = (row: Order) => row.name;

const text: Column<Order> = { title: "Order", cell: (row) => row.name };
// Words and symbols, with the row's own type in every function.
const columns: TableProps<Order>["columns"] = [
  text,
  { title: "Total", cell: (row) => row.name.length, align: "end", width: { fixed: 90 } },
  {
    title: "Decision",
    width: { min: 200, default: 260 },
    actions: {
      name: (row) => row.name,
      words: (row) =>
        row.approved
          ? { state: "done", label: `Approved, ${row.approved}`, undo: run }
          : [
              { label: "Approve", icon: "check", onClick: run },
              { label: "Reject", icon: "x", danger: true, onClick: run },
            ],
    },
  },
  {
    title: "Tools",
    drop: true,
    actions: {
      name,
      symbols: [
        (row) => ({ label: "Print", icon: "printer", href: `/print/${row.id}` }),
        (row) => (row.approved ? { state: "running", label: "Sending" } : undefined),
      ],
    },
  },
];
const layout = createTableLayout<Order>({
  columns: [
    { ...text, id: "order" },
    { id: "tools", title: "Tools", actions: { name, symbols: [() => undefined] } },
  ],
});

// A column of a personal layout keeps holding text, for code that reads its cells.
const kept: LayoutColumn<Order> = { ...text, id: "order" };
void kept.cell;
// A layout with text only returns such columns, so code that reads or exports them needs no check.
const plain = createTableLayout<Order>({ columns: [{ id: "order", title: "Order", cell: (row) => row.name }] });
const read = plain
  .columns()
  .filter((column) => plain.visible(column))
  .map((column) => column.cell);
const listed: readonly LayoutColumn<Order>[] = plain.columns();
const named: TableLayout<Order> = plain;
// Both kinds of layout go into the table and its menu.
const tables: TableProps<Order>["columns"][] = [plain, layout, named];
const menus: ColumnMenuProps<Order>["layout"][] = [plain, layout, named];
void [read, listed, tables, menus];
// @ts-expect-error A layout with a column of actions returns columns that may hold no text.
const mixedList: readonly LayoutColumn<Order>[] = layout.columns();
void mixedList;

// @ts-expect-error A column holds text or actions, never both.
const both: TableColumn<Order> = { title: "Order", cell: (row: Order) => row.name, actions: { name, words: () => [] } };
// @ts-expect-error A column needs one of the two.
const neither: TableColumn<Order> = { title: "Order" };
// @ts-expect-error Words or symbols, never both.
const mixed: ActionsColumn<Order> = { title: "Tools", actions: { name, words: () => [], symbols: [() => undefined] } };
// @ts-expect-error The table gives symbols their width.
const sized: ActionsColumn<Order> = { title: "Tools", width: { fixed: 90 }, actions: { name, symbols: [() => undefined] } };
// @ts-expect-error At most three symbols.
const four: ActionsColumn<Order> = { title: "T", actions: { name, symbols: [run, run, run, run] } };
// @ts-expect-error Actions cannot be sorted, filtered, aligned or edited.
const sorted: ActionsColumn<Order> = { title: "Tools", sort: { onSort: run }, actions: { name, words: () => [] } };
// @ts-expect-error An action leads to a page or does something, never both.
const twice: CellAction = { label: "Open", icon: "eye", href: "/", onClick: run };

void [columns, layout, both, neither, mixed, sized, four, sorted, twice];
