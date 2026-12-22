// Recipe: the four positions of a quote. Each cell explains itself. The headers stay available to screen readers.
import { Bar, Pane, Section, Table, Text, Workspace } from "@k2b/ui/v2";

const positions = [
  { name: "Wandregal Eiche", quantity: "1 Stk.", amount: 348 },
  { name: "Wandhalterung", quantity: "2 Stk.", amount: 54 },
  { name: "Montage", quantity: "1 Std.", amount: 65 },
  { name: "Anfahrt", quantity: "16 km", amount: 13 },
];
const total = { name: "Gesamt", quantity: "", amount: positions.reduce((sum, item) => sum + item.amount, 0) };
const rows = [...positions, total];
const amount = (row: (typeof rows)[number]) => `${row.amount.toLocaleString("de-DE")} €`;

export default function QuotePositions(props: { loading?: boolean }) {
  return (
    <Workspace head={<Bar start={<Text type="body">Angebot A-1042</Text>} />}>
      <Pane label="Angebot A-1042">
        <Section title="Positionen">
          <Table
            label="Positionen"
            head={false}
            rows={props.loading ? [] : rows}
            loading={props.loading && { rows: rows.length }}
            columns={[
              {
                title: "Position",
                cell: (row) => (row === total ? <Text weight="medium">{row.name}</Text> : row.name),
                rest: true,
                wrap: true,
              },
              { title: "Menge", cell: (row) => <Text muted>{row.quantity}</Text>, align: "end", width: { fixed: 76 } },
              {
                title: "Betrag",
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
