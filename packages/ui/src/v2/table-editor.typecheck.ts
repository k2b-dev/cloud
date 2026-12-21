import type { Column, LayoutColumn, TableEditor } from "./index";

type Order = { cents: number; quantity: number | null; due: string };
const price = {
  title: "Price",
  cell: (row: Order) => String(row.cents),
};
const amount = {
  input: "number",
  scale: 2,
  value: (row) => row.cents,
  validate: (value) => (value < 0 ? "Negative" : undefined),
  save: async (row, value, { signal }) => {
    if (!signal.aborted) row.cents = value;
  },
} satisfies TableEditor<Order>;

// Existing columns without nullable retain a number all the way through an inline editor.
const gross = {
  ...price,
  id: "gross",
  editor: {
    input: "number",
    value: (row) => row.cents,
    save: async (_, value) => {
      value.toFixed();
    },
  },
} satisfies Column<Order>;

const quantity = {
  id: "quantity",
  title: "Quantity",
  cell: (row) => String(row.quantity ?? ""),
  editor: {
    input: "number",
    nullable: true,
    value: (row) => row.quantity,
    validate: (value) => (value !== null && value < 0 ? "Negative" : undefined),
    save: async (row, value) => {
      // @ts-expect-error Clearing this field passes null to save.
      value.toFixed();
      row.quantity = value;
    },
  },
} satisfies LayoutColumn<Order>;

const due = {
  input: "date",
  clearable: true,
  value: (row) => row.due,
  save: async (row, day) => {
    row.due = day;
  },
} satisfies TableEditor<Order>;

const read: Column<Order> = { ...price, readOnlyReason: "Calculated" };
// @ts-expect-error An editable column needs an id.
const missing: Column<Order> = { ...price, editor: amount };
// @ts-expect-error A computed column and an editor are mutually exclusive.
const both: LayoutColumn<Order> = { ...price, id: "gross", editor: amount, readOnlyReason: "Calculated" };
// @ts-expect-error Only numbers support nullable.
const wrong: TableEditor<Order> = { ...due, nullable: true };
// @ts-expect-error A nullable getter needs nullable: true.
const ambiguous: TableEditor<Order> = { ...amount, value: (row: Order) => row.quantity };

void [gross, quantity, read, missing, both, wrong, ambiguous];
