import { Button, type Column, Pane, Table, Text, Workspace } from "../src/v2";

// Tables for the sign before a cell's word (src/v2/table-signs.browser.test.ts). All names are invented.

export type SignsScene = "payments" | "long" | "loading" | "tree";
export type SignsSnapshot = { scene: SignsScene };

type Payment = { id: string; name: string; way: string; state: string; note: string };

const ways: Record<string, string> = { card: "credit-card", cash: "cash", transfer: "building-bank" };
const states: Record<string, { icon?: string; tone?: "ok" | "warn" | "bad" }> = {
  Paid: { icon: "check" },
  Overdue: { icon: "alert-circle", tone: "bad" },
  "Due soon": { icon: "clock", tone: "warn" },
  Open: {},
};

const payments: Payment[] = [
  { id: "p1", name: "Harbor Books", way: "card", state: "Paid", note: "Settled" },
  { id: "p2", name: "Maple and Stone", way: "", state: "Overdue", note: "Second reminder sent to the accounts department on Monday" },
  { id: "p3", name: "Northwind Studio", way: "cash", state: "Open", note: "" },
  { id: "p4", name: "Blue Kettle", way: "transfer", state: "Due soon", note: "Waiting" },
  { id: "p5", name: "Fern Works", way: "other", state: "", note: "Waiting" },
];
const words: Record<string, string> = { card: "Card", cash: "Cash", transfer: "Bank transfer to the savings account", other: "Voucher" };

const stateCell = (row: Payment) => {
  const tone = states[row.state]?.tone;
  return tone ? <Text tone={tone}>{row.state}</Text> : row.state;
};

const columns: readonly Column<Payment>[] = [
  { title: "Customer", cell: (row) => row.name, icon: (row) => (row.id === "p3" ? undefined : "user"), width: { min: 120, default: 190 } },
  { title: "Way", cell: (row) => words[row.way] ?? "", icon: (row) => ways[row.way] ?? "gift", width: { min: 52, default: 140 } },
  { title: "State", cell: stateCell, icon: (row) => states[row.state]?.icon, width: { min: 52, default: 140 } },
  {
    title: "Link",
    cell: (row) => <Text href={`/payments/${row.id}`}>{row.state || "Receipt"}</Text>,
    icon: (row) => states[row.state]?.icon,
    width: { min: 100, default: 130 },
  },
  {
    title: "Action",
    cell: (row) => (
      <Button variant="text" onClick={() => {}}>
        {row.id === "p3" ? "Charge" : "Remind"}
      </Button>
    ),
    icon: (row) => (row.id === "p3" ? undefined : "send"),
    width: { min: 100, default: 130 },
  },
  {
    title: "Note",
    cell: (row) => ({ lines: [row.note, "Since May"] }),
    icon: (row) => (row.note === "Settled" ? "check" : undefined),
    wrap: true,
  },
  { title: "Cut", cell: (row) => words[row.way] ?? "", icon: (row) => ways[row.way], width: { fixed: 72 } },
  { title: "Plain", cell: (row) => row.state, width: { min: 60, default: 90 } },
  { title: "Amount", cell: (row) => `${row.id.slice(1)}20 €`, align: "end", icon: (row) => (row.id === "p1" ? "arrow-down" : undefined) },
];

const long: Payment[] = Array.from({ length: 400 }, (_, index) => ({
  id: `n${index}`,
  name: `Customer ${index + 1}`,
  way: index === 299 ? "card" : "",
  state: "Open",
  note: "",
}));

export const SignsFixture = (props: SignsSnapshot) => (
  <Workspace>
    <Pane label="Payments">
      <Table
        label="Payments"
        rows={props.scene === "long" ? long : props.scene === "loading" ? [] : payments}
        rowKey={(row) => row.id}
        select={
          props.scene === "payments" ? { selected: ["p2"], onChange: () => {}, all: "All payments", row: (row) => row.name } : undefined
        }
        current={props.scene === "payments" ? "p4" : undefined}
        columns={
          props.scene === "long"
            ? [
                { title: "Customer", cell: (row: Payment) => row.name },
                { title: "Way", cell: (row: Payment) => (row.way ? "Card" : "Cash"), icon: (row: Payment) => ways[row.way] },
              ]
            : columns
        }
        virtual={props.scene === "long" ? {} : undefined}
        loading={props.scene === "loading"}
        open={(row) => ({ href: `/customers/${row.id}` })}
        tree={props.scene === "tree" ? { children: () => undefined, branch: (row) => row.id === "p1" } : undefined}
        phone={(row) => ({
          lines: [
            row.name,
            <Text tone={states[row.state]?.tone} icon={states[row.state]?.icon}>
              {row.state || "No state"}
            </Text>,
          ],
        })}
      />
    </Pane>
  </Workspace>
);
