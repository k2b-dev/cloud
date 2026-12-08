import { Pane, StatusRow, Table, Workspace } from "../src/v2";

type Position = { name: string; detail: string; amount: string };
const positions: Position[] = [
  { name: "Brass candlestick", detail: "Pair, around 1880", amount: "120,00 €" },
  { name: "Oak chest", detail: "Iron fittings", amount: "480,00 €" },
  { name: "Delft tile", detail: "Windmill motif", amount: "35,00 €" },
];

/** A short list of positions whose columns explain themselves, with or without its head, loaded or loading. */
export const TableWithoutHeadFixture = (props: { head: boolean; loading?: boolean }) => (
  <Workspace>
    <Pane label="Positions" status={<StatusRow lead="3 positions" />}>
      <Table
        label="Positions"
        head={props.head}
        columns={[
          { title: "Article", cell: (row) => row.name, rest: true },
          { title: "Note", cell: (row) => row.detail, drop: true },
          { title: "Price", cell: (row) => row.amount, align: "end", width: { fixed: 120 } },
        ]}
        rows={props.loading ? [] : positions}
        loading={props.loading ? { rows: positions.length } : undefined}
        phone={(row) => ({ lines: [row.name, row.detail], time: row.amount })}
      />
    </Pane>
  </Workspace>
);
