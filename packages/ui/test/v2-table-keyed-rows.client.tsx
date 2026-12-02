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
      mode: (mode: "plain" | "virtual" | "paging") => void;
      rendered: Map<string, number>;
      phoneRendered: Map<string, number>;
      cellRows: Map<string, Entry>;
      phoneRows: Map<string, Entry>;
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
  const [mode, setMode] = createSignal(window.__keyedTableConfig.virtual ? "virtual" : "plain");
  const rendered = new Map<string, number>();
  const phoneRendered = new Map<string, number>();
  const cellRows = new Map<string, Entry>();
  const phoneRows = new Map<string, Entry>();
  window.__keyedTable = { replace, rows, selected, mode: setMode, rendered, phoneRendered, cellRows, phoneRows };
  const menu = (row: Entry) => <Menu label={`Actions ${row.id}`} items={[{ label: `Inspect ${row.name}`, href: `#inspect-${row.id}` }]} />;
  return (
    <Workspace>
      <Pane label="Entries">
        <Menu.Context items={[{ label: "Inspect entry", href: "#inspect" }]}>
          <div style={{ display: "contents" }}>
            {window.__keyedTableConfig.keyed ? (
              <Table
                label="Entries"
                rows={rows()}
                rowKey={(row) => row.id}
                select={{ selected: selected(), onChange: setSelected, all: "All entries", row: (row) => `Select ${row.id}` }}
                open={(row) => ({ href: `#${row.id}` })}
                virtual={mode() === "virtual" ? { restoreKey: "keyed-rows" } : undefined}
                paging={
                  mode() === "paging"
                    ? { hasMore: () => false, loadingMore: () => false, error: () => null, loadMore: async () => {} }
                    : undefined
                }
                columns={[
                  {
                    title: "Name",
                    cell: (row) => {
                      cellRows.set(row.id, row);
                      rendered.set(row.id, (rendered.get(row.id) ?? 0) + 1);
                      return row.name;
                    },
                    width: { min: 120, default: 240 },
                  },
                  { title: "Value", cell: (row) => String(row.value) },
                  {
                    title: "Edit",
                    cell: (row) => (
                      <button type="button" aria-label={`Edit ${row.id}`}>
                        {row.name}
                      </button>
                    ),
                  },
                  { title: "Actions", cell: menu },
                ]}
                phone={(row) => {
                  phoneRendered.set(row.id, (phoneRendered.get(row.id) ?? 0) + 1);
                  phoneRows.set(row.id, row);
                  return {
                    lines: [row.name, String(row.value)],
                    marks: (
                      <>
                        <button type="button" aria-label={`Edit ${row.id}`}>
                          {row.name}
                        </button>
                        {menu(row)}
                      </>
                    ),
                  };
                }}
              />
            ) : (
              <Table
                label="Entries"
                rows={rows()}
                columns={[{ title: "Name", cell: (row) => `${rows().indexOf(row) + 1}: ${row.name}` }]}
              />
            )}
          </div>
        </Menu.Context>
      </Pane>
    </Workspace>
  );
}, root);
