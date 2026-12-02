import { Pane, Table, Text, type WidthPersistence, Workspace } from "../src/v2";

export type WidthsSnapshot = { split: WidthPersistence; table: WidthPersistence; virtual?: boolean };

export const Fixture = (props: WidthsSnapshot) => (
  <Workspace>
    <Pane.Split persist={props.split}>
      <Pane label="Orders" persistIndex={0} width={{ min: 240, default: 320 }}>
        <Text>Open orders</Text>
      </Pane>
      <Pane label="Order details">
        <Table
          label="Order lines"
          persist={props.table}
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
          columns={[
            { title: "Item", width: { min: 120, default: 220 }, cell: (row) => row.name },
            { title: "State", cell: (row) => row.status },
          ]}
        />
      </Pane>
    </Pane.Split>
  </Workspace>
);
