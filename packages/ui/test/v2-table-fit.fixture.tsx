import { Pane, Table, Workspace } from "../src/v2";

type Order = { id: string; customer: string; subject: string; due: string; state: string; amount: string };
const orders: Order[] = [
  {
    id: "o1",
    customer: "Northwind Traders",
    subject: "Spring catalogue print run",
    due: "12.03.2027",
    state: "Open",
    amount: "1.240,00 €",
  },
  {
    id: "o2",
    customer: "Blue Harbor Books",
    subject: "Reading lamp replacement parts",
    due: "18.03.2027",
    state: "Shipped",
    amount: "86,50 €",
  },
  {
    id: "o3",
    customer: "Maple & Stone Studio",
    subject: "Framing for the autumn show",
    due: "02.04.2027",
    state: "Paid",
    amount: "3.910,00 €",
  },
];

/**
 * Six columns (text, text, date, state, amount and the rows' "…"), 864 px with their declared widths, in a pane that
 * fills the window: a window of 1440 px holds them, one of 768 px does not (#6117).
 */
export const TableFitFixture = () => (
  <Workspace>
    <Pane label="Orders">
      <Table
        label="Orders"
        rows={orders}
        rowKey={(row) => row.id}
        columns={[
          { title: "Customer", cell: (row) => row.customer, rest: true, width: { min: 180, default: 220 } },
          { title: "Subject", cell: (row) => row.subject, width: { min: 160, default: 240 } },
          { title: "Due", cell: (row) => row.due, width: { fixed: 120 } },
          { title: "State", cell: (row) => row.state, width: { fixed: 120 } },
          { title: "Amount", cell: (row) => row.amount, align: "end", width: { fixed: 120 } },
        ]}
        menu={() => [{ label: "Open", onClick: () => undefined }]}
        phone={(row) => ({ lines: [row.customer, row.subject], time: row.amount })}
      />
    </Pane>
  </Workspace>
);
