import { Pane, Table, Workspace } from "../src/v2";

const rows = [
  { key: "north", name: "North workshop", note: "Ready for review", amount: "240.00" },
  { key: "south", name: "South workshop", note: "Two open tasks", amount: "180.00" },
];

/** `first`: the width of the first column, which decides whether the two texts have room beside each other. */
export const SelectLinesFixture = (props: { first: number }) => (
  <Workspace>
    <Pane label="Workshops">
      <Table
        label="Workshops"
        columns={[
          { title: "Workshop", width: { fixed: props.first }, cell: (row) => ({ lines: [row.name, row.note] }) },
          { title: "Amount", align: "end", cell: (row) => row.amount },
        ]}
        rows={rows}
        rowKey={(row) => row.key}
        select={{ selected: ["north"], onChange: () => undefined, all: "All workshops", row: (row) => row.name }}
        group={() => ({ key: "open", head: () => "Open workshops", count: "2" })}
        phone={(row) => ({ lines: [row.name, row.note], time: row.amount })}
      />
    </Pane>
  </Workspace>
);
