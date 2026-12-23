// Recipe: the four positions of a quote. Each cell explains itself. The headers stay available to screen readers.
import { Bar, Pane, Section, Table, Text, Workspace } from "@k2b/ui/v2";

const positions = [
  { name: "Oak wall shelf", quantity: "1 pc", amount: 348 },
  { name: "Wall bracket", quantity: "2 pcs", amount: 54 },
  { name: "Assembly", quantity: "1 h", amount: 65 },
  { name: "Travel", quantity: "16 km", amount: 13 },
];
const total = { name: "Total", quantity: "", amount: positions.reduce((sum, item) => sum + item.amount, 0) };
const rows = [...positions, total];
const amount = (row: (typeof rows)[number]) => `€${row.amount.toLocaleString("en-GB")}`;

export default function QuotePositions(props: { loading?: boolean }) {
  return (
    <Workspace head={<Bar start={<Text type="lead">Quote A-1042</Text>} />}>
      <Pane label="Quote A-1042">
        <Section title="Line items">
          <Table
            label="Line items"
            head={false}
            rows={props.loading ? [] : rows}
            loading={props.loading && { rows: rows.length }}
            columns={[
              {
                title: "Line item",
                cell: (row) => (row === total ? <Text weight="medium">{row.name}</Text> : row.name),
                rest: true,
                wrap: true,
              },
              { title: "Quantity", cell: (row) => <Text muted>{row.quantity}</Text>, align: "end", width: { fixed: 76 } },
              {
                title: "Amount",
                cell: (row) => (row === total ? <Text weight="medium">{amount(row)}</Text> : amount(row)),
                align: "end",
                width: { fixed: 96 },
              },
            ]}
          />
        </Section>
      </Pane>
    </Workspace>
  );
}

export const states = {
  loading: () => <QuotePositions loading />,
};
