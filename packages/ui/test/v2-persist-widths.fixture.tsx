import { createTableLayout, Pane, Table, type TableLayoutValue, Text, type WidthPersistence, Workspace } from "../src/v2";

export type WidthsSnapshot = { split: WidthPersistence; table?: TableLayoutValue; virtual?: boolean };

export const Fixture = (props: WidthsSnapshot) => (
  <Workspace>
    <Pane.Split persist={props.split}>
      <Pane label="Orders" persistIndex={0} width={{ min: 240, default: 320 }}>
        <Text>Open orders</Text>
      </Pane>
      <Pane label="Order details">
        <Table
          label="Order lines"
          virtual={props.virtual ? { restoreKey: "order-lines" } : undefined}
          rowKey={(row) => row.name}
          rows={
            props.virtual
              ? Array.from({ length: 100 }, (_, index) => ({ name: `Order line ${index}`, status: "Ready" }))
              : [
                  { name: "Oak dining table", status: "Ready" },
                  { name: "Walnut sideboard", status: "In progress" },
                ]
          }
          columns={createTableLayout<{ name: string; status: string }>({
            key: "order-lines",
            initial: props.table,
            columns: [
              { id: "item", title: "Item", width: { min: 120, default: 220 }, cell: (row) => row.name },
              { id: "state", title: "State", width: { min: 100, default: 160 }, rest: true, cell: (row) => row.status },
              { id: "code", title: "Code", width: { fixed: 96 }, cell: () => "AB" },
              { id: "type", title: "Type", width: { min: 120, default: 170 }, cell: () => "Order" },
              { id: "location", title: "Location", width: { min: 120, default: 200 }, cell: () => "Hall" },
              { id: "open", title: "Open", width: { fixed: 150 }, cell: () => "10" },
            ],
          })}
        />
      </Pane>
    </Pane.Split>
  </Workspace>
);
