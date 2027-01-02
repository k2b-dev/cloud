import { createSignal, Show } from "solid-js";
import { Button, Chip, type Column, Inline, Pane, Table, Text, Workspace } from "../src/v2";

// Tables for the sign before a cell's word (src/v2/table-signs.browser.test.ts). All names are invented.

export type SignsScene = "payments" | "long" | "loading" | "tree" | "mixed" | "pairs";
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

/** What a press ran, for the test to read. */
const ran = (deed: string) => () => {
  document.body.dataset.ran = `${document.body.dataset.ran ?? ""} ${deed}`.trim();
};

type Case = { id: string; empty: string };
const cases: Case[] = [{ id: "c1", empty: "" }];
/** A state that changes in place, without a new row. */
const [late, setLate] = createSignal(false);
const sign = () => "clock";

// cells that hold more than one thing, nothing at all, or a toned word deeper down
const mixed: readonly Column<Case>[] = [
  {
    title: "Buttons",
    icon: sign,
    cell: () => (
      <>
        <Button variant="text" onClick={ran("approve")}>
          Approve
        </Button>
        <Button variant="text" onClick={ran("reject")}>
          Reject
        </Button>
      </>
    ),
  },
  {
    title: "Links",
    icon: sign,
    cell: () => (
      <>
        <Text href="/invoice">Invoice</Text> <Text href="/receipt">Receipt</Text>
      </>
    ),
  },
  {
    title: "After words",
    icon: sign,
    cell: () => (
      <>
        Paid by <Text href="/invoice">Invoice 12</Text>
      </>
    ),
  },
  { title: "Empty text", icon: sign, cell: (row) => <Text>{row.empty}</Text> },
  { title: "Empty tone", icon: sign, cell: (row) => <Text tone="bad">{row.empty}</Text> },
  {
    title: "Empty show",
    icon: sign,
    cell: (row) => (
      <Show when={row.empty}>
        <Text>{row.empty}</Text>
      </Show>
    ),
  },
  { title: "Empty part", icon: sign, cell: (row) => <>{row.empty}</> },
  {
    title: "Deep",
    icon: sign,
    cell: () => (
      <Inline>
        <Text href="/late">
          <Text tone="bad">Late</Text>
        </Text>
      </Inline>
    ),
  },
  {
    title: "Danger",
    icon: sign,
    cell: () => (
      <Button variant="text" danger onClick={ran("remove")}>
        Remove
      </Button>
    ),
  },
  {
    title: "Quiet chip",
    icon: sign,
    cell: () => (
      <Chip status="ok" quiet>
        Fine
      </Chip>
    ),
  },
  { title: "Chip", icon: sign, cell: () => <Chip status="ok">Fine</Chip> },
  ...(["ok", "warn", "bad", "running", "neutral", "open"] as const).map((status) => ({
    title: `Quiet ${status}`,
    icon: sign,
    cell: () => (
      <Chip status={status} quiet>
        Word
      </Chip>
    ),
  })),
  ...(["warn", "bad", "running", "neutral", "open"] as const).map((status) => ({
    title: `Chip ${status}`,
    icon: sign,
    cell: () => <Chip status={status}>Word</Chip>,
  })),
  { title: "Proposed", icon: sign, cell: () => <Chip ai>Word</Chip> },
  { title: "Yours", icon: sign, cell: () => <Chip yours>Word</Chip> },
  {
    title: "Suffix",
    icon: sign,
    cell: () => (
      <>
        Card <Text tone="bad">declined</Text>
      </>
    ),
  },
  { title: "Live", icon: sign, cell: () => <Text tone={late() ? "bad" : undefined}>{late() ? "Overdue" : "Open"}</Text> },
  { title: "Change", cell: () => <Button onClick={() => setLate(true)}>Set late</Button> },
  { title: "End", icon: sign, align: "end", cell: () => "120 €" },
];

export const SignsFixture = (props: SignsSnapshot) => (
  <Show
    when={props.scene !== "pairs"}
    fallback={
      <Workspace>
        <Pane label="Pairs">
          <Table label="Pairs" rows={payments.slice(0, 2)} rowKey={(row) => row.id} columns={pairs} />
        </Pane>
      </Workspace>
    }
  >
    <Show when={props.scene !== "mixed"} fallback={<Mixed />}>
      <Tables {...props} />
    </Show>
  </Show>
);

// two texts of a cell, which a wide table stands beside each other
const pairs: readonly Column<Payment>[] = [
  { title: "Customer", cell: (row) => row.name, width: { fixed: 200 } },
  { title: "State", cell: (row) => ({ lines: [row.state, "Since May"] }), icon: (row) => states[row.state]?.icon, width: { fixed: 200 } },
  { title: "Amount", cell: () => ({ lines: ["120 €", "net"] }), align: "end", icon: () => "clock", width: { fixed: 200 } },
];

const Mixed = () => (
  <Workspace>
    <Pane label="Cases">
      <Table label="Cases" rows={cases} rowKey={(row) => row.id} columns={mixed.map((column) => ({ ...column, width: { fixed: 170 } }))} />
    </Pane>
  </Workspace>
);

const Tables = (props: SignsSnapshot) => (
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
