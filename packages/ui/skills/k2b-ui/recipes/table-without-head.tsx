// Recipe: a short table without its head. The positions of an order explain themselves (an article, how many, what it
// costs), so the column heads would only repeat what the cells say: `head={false}` leaves them out, the first row
// starts the section, and the column names stay for assistive technology. A long table, one to sort or to select in,
// keeps its head.
import { Bar, Pane, Section, StatusRow, Table, Text, Workspace } from "@k2b/ui/v2";

type Position = { number: string; name: string; count: number; amount: string };

const positions: Position[] = [
  { number: "P-1", name: "Messingleuchter, Paar, um 1880", count: 1, amount: "240,00 €" },
  { number: "P-2", name: "Eichentruhe mit Eisenbeschlägen", count: 1, amount: "480,00 €" },
  { number: "P-3", name: "Delfter Fliese, Windmühle", count: 6, amount: "210,00 €" },
  { number: "P-4", name: "Versand, versichert", count: 1, amount: "45,00 €" },
];

const pieces = (count: number) => `${count} Stück`;

type Props = { loading?: boolean };

export default function OrderPositions(props: Props) {
  return (
    <Workspace head={<Bar start={<Text type="body">Auftrag A-2611-0042</Text>} />}>
      <Pane label="Auftrag A-2611-0042" status={<StatusRow lead="Offen" facts={[{ value: "975,00 €", after: "gesamt" }]} />}>
        <Section title="Positionen" count={props.loading ? undefined : positions.length}>
          <Table
            label="Positionen"
            head={false}
            rows={props.loading ? [] : positions}
            rowKey={(row) => row.number}
            loading={props.loading ? { rows: positions.length } : undefined}
            columns={[
              { title: "Artikel", cell: (row) => row.name, rest: true },
              { title: "Menge", cell: (row) => pieces(row.count), align: "end", width: { fixed: 96 }, drop: true },
              { title: "Betrag", cell: (row) => row.amount, align: "end", width: { fixed: 112 } },
            ]}
            phone={(row) => ({ lines: [row.name, pieces(row.count)], time: row.amount })}
          />
        </Section>
      </Pane>
    </Workspace>
  );
}

// The states Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  loading: () => <OrderPositions loading />,
};
