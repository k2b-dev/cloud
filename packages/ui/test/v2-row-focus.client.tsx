import { createSignal, For, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { type EmptyProps, List, Pane, Row, Table, VirtualList, Workspace } from "../src/v2";

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** Which page the test opens: the small lists and tables, a virtual list, a virtual table, or a phone table. */
    __rowFocusScene?: "main" | "virtual" | "table-virtual" | "phone-virtual" | "phone-paging";
    /** Takes rows away at once, as a delete, a filter or a live update does. */
    __rowFocus?: (list: Lists, keys: string[]) => void;
  }
}

// Lists and tables whose rows each open with a link and have deeds that take the row away
// (src/v2/row-focus.browser.test.ts).
const many = (name: string) => Array.from({ length: 300 }, (_, at) => `${name} ${at + 1}`);
const signals = {
  list: createSignal(["Anna", "Bert", "Carla", "Dora"]),
  table: createSignal(["Tisch", "Stuhl", "Lampe"]),
  virtual: createSignal(many("Eintrag")),
  tasks: createSignal(["Angebot", "Rechnung", "Mahnung"]),
  letters: createSignal(["A", "B", "C", "D", "E"]),
  emptied: createSignal(["Letzter"]),
  stock: createSignal(many("Artikel")),
};
type Lists = keyof typeof signals;
const rows = (list: Lists) => signals[list][0]();
const remove = (list: Lists, keys: string[]) => signals[list][1]((now) => now.filter((row) => !keys.includes(row)));
window.__rowFocus = remove;
const deed = (list: Lists, row: string) => ({ label: "Löschen", onClick: () => remove(list, [row]) });
const button = (list: Lists, row: string, label = "Löschen") => (
  <button type="button" onClick={() => remove(list, [row])}>
    {label}
  </button>
);
const furniture = (list: Lists, extra: { empty?: EmptyProps; virtual?: { restoreKey: string } } = {}) => (
  <Table
    label={list === "emptied" ? "Ablage" : list === "stock" ? "Lager" : "Möbel"}
    rows={rows(list)}
    rowKey={(row) => row}
    open={(row) => ({ href: `#${row}` })}
    columns={[
      { title: "Name", cell: (row) => row },
      { title: "Tat", cell: (row) => button(list, row) },
    ]}
    empty={extra.empty}
    virtual={extra.virtual}
  />
);
const phoneTable = (paging: boolean) => (
  <Table
    label="Lager"
    rows={rows("stock")}
    rowKey={(row) => row}
    open={(row) => ({ href: `#${row}` })}
    phone={(row) => ({ lines: [row, "Lager Nord"] })}
    virtual={paging ? undefined : { restoreKey: "row-focus-phone" }}
    paging={paging ? { hasMore: () => false, loadingMore: () => false, error: () => null, loadMore: async () => {} } : undefined}
    columns={[{ title: "Name", cell: (row) => row }]}
  />
);
const scenes: Record<NonNullable<Window["__rowFocusScene"]>, () => JSX.Element> = {
  main: () => (
    <>
      {furniture("table")}
      <List label="Personen">
        <For each={rows("list")}>{(name) => <Row lines={[name]} href={`#${name}`} action={deed("list", name)} />}</For>
      </List>
      {/* a deed that another row has at another place: the row of three deeds has "Bearbeiten" where this one has "Löschen" */}
      <List label="Aufgaben">
        <For each={rows("tasks")}>
          {(name) => (
            <Row
              lines={[name]}
              href={`#${name}`}
              end={name === "Angebot" ? button("tasks", name) : [button("tasks", name, "Bearbeiten"), button("tasks", name)]}
            />
          )}
        </For>
      </List>
      <List label="Buchstaben">
        <For each={rows("letters")}>{(name) => <Row lines={[name]} href={`#${name}`} action={deed("letters", name)} />}</For>
      </List>
      {furniture("emptied", { empty: { icon: "inbox", text: "Die Ablage ist leer." } })}
    </>
  ),
  virtual: () => (
    <VirtualList
      label="Einträge"
      items={rows("virtual")}
      rowKey={(row) => row}
      restoreKey="row-focus"
      row={(row) => <Row lines={[row()]} href={`#${row()}`} action={deed("virtual", row())} />}
    />
  ),
  "table-virtual": () => furniture("stock", { virtual: { restoreKey: "row-focus-table" } }),
  "phone-virtual": () => phoneTable(false),
  "phone-paging": () => phoneTable(true),
};
const root = document.getElementById("root");
if (!root) throw new Error("row-focus: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Zeilen">{scenes[window.__rowFocusScene ?? "main"]()}</Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
