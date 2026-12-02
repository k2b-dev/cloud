import { createSignal } from "solid-js";
import { Row, Table, Text } from "../src/v2/content";
import { Pane, Workspace } from "../src/v2/layout";
import { VirtualList } from "../src/v2/virtual-list";

// A virtual list and a virtual table of 60 rows. Rows 1 and 10 to 39 cannot be chosen: more than one window of them.
const rows = Array.from({ length: 60 }, (_, index) => ({ id: `r${index}`, name: `Row ${index}`, index }));
const unavailable = (row: (typeof rows)[number]) => (row.index === 1 || (row.index >= 10 && row.index < 40) ? "Already paid" : undefined);

declare global {
  interface Window {
    __unavailableForm: "list" | "table";
  }
}

export const Demo = () => {
  const [selected, setSelected] = createSignal<readonly string[]>([]);
  const form = typeof window === "undefined" ? "list" : window.__unavailableForm;
  return (
    <Workspace>
      <Pane label="Rows" status={<Text>Keys: {selected().join(",") || "none"}</Text>}>
        {form === "table" ? (
          <Table
            label="Rows"
            rows={rows}
            rowKey={(row) => row.id}
            virtual={{ restoreKey: "unavailable-table" }}
            columns={[{ title: "Name", cell: (row) => row.name }]}
            open={() => ({ onOpen: () => {} })}
            phone={(row) => ({ lines: [row.name, "Line two"] })}
            select={{ selected: selected(), onChange: setSelected, all: "All rows", row: (row) => `Select ${row.name}`, unavailable }}
          />
        ) : (
          <VirtualList label="Rows" items={rows} rowKey={(row) => row.id} restoreKey="unavailable-list">
            {(row) => (
              <Row
                lines={[row.name]}
                icon="file"
                onOpen={() => {}}
                select={{
                  selected: selected().includes(row.id),
                  unavailable: unavailable(row),
                  onChange: (on) =>
                    setSelected((before) =>
                      on ? [...before.filter((key) => key !== row.id), row.id] : before.filter((key) => key !== row.id),
                    ),
                }}
              />
            )}
          </VirtualList>
        )}
      </Pane>
    </Workspace>
  );
};
