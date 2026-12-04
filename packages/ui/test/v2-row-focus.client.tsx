import { createSignal, For } from "solid-js";
import { render } from "solid-js/web";
import { List, Pane, Row, Table, VirtualList, Workspace } from "../src/v2";

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** Takes rows away as a delete, a filter or a live update does: from the list, the table or the virtual list. */
    __rowFocus?: { list: (keys: string[]) => void; table: (keys: string[]) => void; virtual: (keys: string[]) => void };
  }
}

// A list, a table and a virtual list whose rows each open with a link and have a deed, "Löschen", that takes the row
// away (src/v2/row-focus.browser.test.ts).
const [list, setList] = createSignal(["Anna", "Bert", "Carla", "Dora"]);
const [table, setTable] = createSignal(["Tisch", "Stuhl", "Lampe"]);
const [virtual, setVirtual] = createSignal(Array.from({ length: 300 }, (_, at) => `Eintrag ${at + 1}`));
const without = (keys: string[]) => (rows: string[]) => rows.filter((row) => !keys.includes(row));
window.__rowFocus = {
  list: (keys) => setList(without(keys)),
  table: (keys) => setTable(without(keys)),
  virtual: (keys) => setVirtual(without(keys)),
};
const root = document.getElementById("root");
if (!root) throw new Error("row-focus: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Zeilen">
        <Table
          label="Möbel"
          rows={table()}
          rowKey={(row) => row}
          open={(row) => ({ href: `#${row}` })}
          columns={[
            { title: "Name", cell: (row) => row },
            {
              title: "Tat",
              cell: (row) => (
                <button type="button" onClick={() => setTable(without([row]))}>
                  Löschen
                </button>
              ),
            },
          ]}
        />
        <List label="Personen">
          <For each={list()}>
            {(name) => <Row lines={[name]} href={`#${name}`} action={{ label: "Löschen", onClick: () => setList(without([name])) }} />}
          </For>
        </List>
        <VirtualList
          label="Einträge"
          items={virtual()}
          rowKey={(row) => row}
          restoreKey="row-focus"
          row={(row) => (
            <Row lines={[row()]} href={`#${row()}`} action={{ label: "Löschen", onClick: () => setVirtual(without([row()])) }} />
          )}
        />
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
