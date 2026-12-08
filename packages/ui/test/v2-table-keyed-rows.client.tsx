import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Menu, Pane, Table, Workspace } from "../src/v2";

type Entry = { id: string; name: string; value: number };
declare global {
  interface Window {
    __keyedTableConfig: { virtual: boolean; keyed: boolean };
    /** The boxes a page began to observe inside a ResizeObserver delivery. */
    __observedInDelivery: string[];
    __keyedTable: {
      replace: (rows: Entry[]) => void;
      rows: () => Entry[];
      selected: () => readonly string[];
      mode: (mode: "plain" | "virtual" | "paging") => void;
      rendered: Map<string, number>;
      phoneRendered: Map<string, number>;
      cellRows: Map<string, Entry>;
      phoneRows: Map<string, Entry>;
      callbacks: Map<string, number>;
      decorate: (on: boolean) => void;
      tree: (on: boolean) => void;
      group: (label: string) => void;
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
  const callbacks = new Map<string, number>();
  const [decorated, decorate] = createSignal(false);
  const [tree, setTree] = createSignal(false);
  const [group, setGroup] = createSignal("");
  const called = (kind: string, row: Entry) => {
    const key = `${kind}:${row.id}`;
    callbacks.set(key, (callbacks.get(key) ?? 0) + 1);
  };
  window.__keyedTable = {
    replace,
    rows,
    selected,
    mode: setMode,
    rendered,
    phoneRendered,
    cellRows,
    phoneRows,
    callbacks,
    decorate,
    tree: setTree,
    group: setGroup,
  };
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
                select={{
                  selected: selected(),
                  onChange: setSelected,
                  all: "All entries",
                  row: (row) => {
                    called("select", row);
                    return `Select ${row.id}`;
                  },
                }}
                open={(row) => {
                  called("open", row);
                  return { href: `#${row.id}` };
                }}
                tree={tree() ? { children: () => undefined, branch: () => false } : undefined}
                group={
                  group()
                    ? () => ({
                        key: "r0",
                        head: () => group(),
                        meta: String(rows().length),
                        action: { label: "Group action", onClick: () => {} },
                      })
                    : undefined
                }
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
                    mark: decorated()
                      ? (row) => {
                          called("mark", row);
                          return { icon: "file", label: `Mark ${row.id}` };
                        }
                      : undefined,
                  },
                  {
                    title: "Value",
                    cell: (row) => String(row.value),
                    avatar: decorated()
                      ? (row) => {
                          called("avatar", row);
                          return { name: row.name };
                        }
                      : undefined,
                  },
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
