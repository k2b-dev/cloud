import { type Column, Pane, StatusRow, Table, Workspace } from "../src/v2";

type Position = { name: string; detail: string; amount: string };
const positions: Position[] = [
  { name: "Brass candlestick", detail: "Pair, around 1880", amount: "120,00 €" },
  { name: "Oak chest", detail: "Iron fittings", amount: "480,00 €" },
  { name: "Delft tile", detail: "Windmill motif", amount: "35,00 €" },
];
// `satisfies`, not an annotation: a `Column<T>[]` may sort, which a table without a head refuses
const columns = [
  { title: "Article", cell: (row) => row.name, rest: true },
  { title: "Note", cell: (row) => row.detail, drop: true },
  { title: "Price", cell: (row) => row.amount, align: "end", width: { fixed: 120 } },
] satisfies Column<Position>[];

/** A short list of positions whose columns explain themselves, with or without its head, loaded or loading. */
export const TableWithoutHeadFixture = (props: { head: boolean; loading?: boolean }) => {
  const shared = () => ({
    label: "Positions",
    columns,
    rows: props.loading ? [] : positions,
    loading: props.loading ? { rows: positions.length } : undefined,
    phone: (row: Position) => ({ lines: [row.name, row.detail] as const, time: row.amount }),
  });
  return (
    <Workspace>
      <Pane label="Positions" status={<StatusRow lead="3 positions" />}>
        {props.head ? <Table {...shared()} /> : <Table {...shared()} head={false} />}
      </Pane>
    </Workspace>
  );
};
