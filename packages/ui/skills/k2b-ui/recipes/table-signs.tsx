// Recipe: a table of payments whose ways and some states lead with a small sign. All words of a column start on one line.
import { Bar, Pane, Table, Text, Workspace } from "@k2b/ui/v2";

const ways = {
  card: { label: "Card", icon: "credit-card" },
  cash: { label: "Cash", icon: "cash" },
  transfer: { label: "Bank transfer", icon: "building-bank" },
  debit: { label: "Direct debit", icon: "repeat" },
};

// Only a state that helps to find a row has a sign: an open payment is the ordinary case and has none.
const paymentStates: Record<"paid" | "open" | "overdue", { label: string; icon?: string; tone?: "bad" }> = {
  paid: { label: "Paid", icon: "check" },
  open: { label: "Open" },
  overdue: { label: "Overdue", icon: "alert-circle", tone: "bad" },
};

type Payment = { number: string; customer: string; way: keyof typeof ways; state: keyof typeof paymentStates; amount: number };

const payments: Payment[] = [
  { number: "PA-2611-0108", customer: "Brandt Timber", way: "transfer", state: "overdue", amount: 1280 },
  { number: "PA-2611-0109", customer: "Northgate Paints", way: "card", state: "paid", amount: 349.9 },
  { number: "PA-2611-0110", customer: "Kraus Haulage", way: "debit", state: "open", amount: 2115 },
  { number: "PA-2611-0111", customer: "Oswald family", way: "cash", state: "paid", amount: 420.5 },
  { number: "PA-2611-0112", customer: "Northdale Depot", way: "transfer", state: "open", amount: 86.4 },
  { number: "PA-2611-0113", customer: "Winter Architects", way: "card", state: "paid", amount: 140 },
];

const euro = (amount: number) => `€${amount.toLocaleString("en-GB", { minimumFractionDigits: 2 })}`;

const stateWord = (row: Payment) => {
  const { label, tone } = paymentStates[row.state];
  return tone ? <Text tone={tone}>{label}</Text> : label;
};

export default function Payments(props: { loading?: boolean }) {
  return (
    <Workspace head={<Bar start={<Text type="lead">Payments</Text>} />}>
      <Pane label="Payments">
        <Table
          label="Payments"
          rows={props.loading ? [] : payments}
          loading={props.loading && { rows: payments.length }}
          rowKey={(row) => row.number}
          // On the phone the app draws the lines, so it gives the sign there with `Text icon`: a row without one has no gap.
          phone={(row) => ({
            lines: [
              row.customer,
              <Text icon={paymentStates[row.state].icon} tone={paymentStates[row.state].tone}>
                {paymentStates[row.state].label} · {ways[row.way].label}
              </Text>,
            ],
            time: euro(row.amount),
          })}
          columns={[
            { title: "Customer", width: { min: 160, default: 240 }, cell: (row) => row.customer },
            {
              title: "Way of payment",
              width: { min: 120, default: 180 },
              cell: (row) => ways[row.way].label,
              icon: (row) => ways[row.way].icon,
            },
            { title: "State", width: { min: 100, default: 140 }, cell: stateWord, icon: (row) => paymentStates[row.state].icon },
            { title: "Amount", width: { min: 100, default: 120 }, align: "end", cell: (row) => euro(row.amount) },
          ]}
        />
      </Pane>
    </Workspace>
  );
}

export const states = {
  loading: () => <Payments loading />,
};
