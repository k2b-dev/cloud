import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Menu, Pane, Table, Workspace } from "../src/v2";

type Entry = { id: string; name: string; value: number };
declare global {
  interface Window {
    __keyedTableConfig: { virtual: boolean; keyed: boolean };
    __keyedTable: {
      replace: (rows: Entry[]) => void;
      rows: () => Entry[];
      selected: () => readonly string[];
    };
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("keyed table: #root is missing");
render(() => {
  const [rows, replace] = createSignal<Entry[]>(
    Array.from({ length: 100 }, (_, index) => Object.freeze({ id: `r${index}`, name: `Entry ${index}`, value: index })),
  );
  const [selected, setSelected] = createSignal<readonly string[]>([]);
  window.__keyedTable = { replace, rows, selected };
  const menu = (row: Entry) => <Menu label={`Actions ${row.id}`} items={[{ label: `Inspect ${row.name}`, href: `#inspect-${row.id}` }]} />;
  return (
    <Workspace>
      <Pane label="Entries">
        {window.__keyedTableConfig.keyed ? (
          <Table
            label="Entries"
            rows={rows()}
            rowKey={(row) => row.id}
            select={{ selected: selected(), onChange: setSelected, all: "All entries", row: (row) => `Select ${row.id}` }}
            open={(row) => ({ href: `#${row.id}` })}
            virtual={window.__keyedTableConfig.virtual ? { restoreKey: "keyed-rows" } : undefined}
            columns={[
              { title: "Name", cell: (row) => row.name, width: { min: 120, default: 240 } },
              { title: "Value", cell: (row) => String(row.value) },
              { title: "Actions", cell: menu },
            ]}
            phone={(row) => ({ lines: [row.name, String(row.value)], marks: menu(row) })}
          />
        ) : (
          <Table label="Entries" rows={rows()} columns={[{ title: "Name", cell: (row) => `${rows().indexOf(row) + 1}: ${row.name}` }]} />
        )}
      </Pane>
    </Workspace>
  );
}, root);
