import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Button, ColumnMenu, createTableLayout, FilterBar, Input, ListOrder, Pane, Table, Tabs, Workspace } from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

// A table as an app sets one up (src/v2/table-actions.browser.test.ts): tabs and filters in one head with the column menu
// at the end of the filter line (without a search, `?plain`, that line stands in the head's own), cells to edit in
// place, and two shortcuts per row, open and delete. The second record is final, so it has nothing to delete. `?menu` is
// a small table without column widths, with one shortcut beside the row's "…". What ran lands in `window.__deeds`.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __deeds?: string[];
  }
}

const did = (deed: string) => {
  window.__deeds = [...(window.__deeds ?? []), deed];
};

type Part = { id: string; name: string; place: string; stock: number; final?: boolean };

const query = defineListQuery({
  key: "parts",
  fields: { stock: field.numberRange({ label: "Bestand" }) },
  sort: { options: { name: { label: "Name" }, stock: { label: "Bestand" } }, default: { field: "name", direction: "asc" } },
});

const Parts = () => {
  const [state, setState] = createSignal(query.parse("").state);
  const [selected, select] = createSignal<readonly string[]>([]);
  const [rows, setRows] = createSignal<Part[]>([
    { id: "scharnier", name: "Scharnier 90°", place: "Regal A3", stock: 24 },
    { id: "griff", name: "Griffleiste Eiche", place: "Regal B1", stock: 8, final: true },
    { id: "schiene", name: "Schubladenschiene", place: "Regal A1", stock: 0 },
  ]);
  const layout = createTableLayout<Part>({
    key: "parts",
    columns: [
      { id: "name", title: "Name", cell: (part) => part.name, width: { min: 180, default: 280 }, rest: true, hideable: false },
      {
        id: "place",
        title: "Lagerort",
        width: { min: 120, default: 200 },
        cell: (part) => part.place,
        editor: {
          input: "text",
          value: (part) => part.place,
          save: async (part, place) => {
            setRows((list) => list.map((one) => (one.id === part.id ? { ...one, place } : one)));
          },
        },
      },
      { id: "stock", title: "Bestand", cell: (part) => String(part.stock), align: "end", width: { min: 100, default: 140 } },
    ],
  });
  return (
    <Workspace>
      <Pane
        label="Teile"
        head={
          <Bar
            start={<Tabs label="Ansichten" items={[{ label: "Alle", icon: "table", count: rows().length, href: "#", current: true }]} />}
            end={<Button variant="ghost" icon="settings" label="Tabelle einrichten" onClick={() => {}} />}
          />
        }
        status={
          <FilterBar
            query={query}
            state={state()}
            onChange={setState}
            search={
              location.search.includes("plain") ? undefined : <Input type="search" icon="search" label="Suchen" placeholder="Suchen" />
            }
            end={
              <>
                <ListOrder query={query} state={state()} onChange={setState} icons />
                <ColumnMenu layout={layout} />
              </>
            }
          />
        }
      >
        <Table
          label="Teile"
          columns={layout}
          rows={rows()}
          rowKey={(part) => part.id}
          open={(part) => ({ href: `#${part.id}` })}
          select={{ selected: selected(), onChange: select, all: "Alle Teile", row: (part) => part.name }}
          rowAction={[
            (part) => ({ icon: "arrow-right", label: `Öffnen: ${part.name}`, href: `#${part.id}` }),
            (part) =>
              part.final
                ? undefined
                : { icon: "trash", label: `Löschen: ${part.name}`, danger: true, onClick: () => did(`delete:${part.id}`) },
          ]}
          phone={(part) => ({ lines: [part.name, part.place] })}
        />
      </Pane>
    </Workspace>
  );
};

/** No column says its width, so the browser shares the row among them. */
const Small = () => (
  <Table
    label="Kleine Tabelle"
    columns={[
      { title: "Name", cell: (part: { id: string; name: string }) => part.name },
      { title: "Kennung", cell: (part) => part.id },
    ]}
    rows={[
      { id: "scharnier", name: "Scharnier 90°" },
      { id: "griff", name: "Griffleiste Eiche" },
    ]}
    rowKey={(part) => part.id}
    rowAction={(part) => ({ icon: "arrow-right", label: `Öffnen: ${part.name}`, href: `#${part.id}` })}
    menu={(part) => [{ icon: "copy", label: "Kopieren", onClick: () => did(`copy:${part.id}`) }]}
    phone={(part) => ({ lines: [part.name, part.id] })}
  />
);

const root = document.getElementById("root");
if (!root) throw new Error("table-actions: #root is missing");
render(() => <LocaleProvider locale="de">{location.search.includes("menu") ? <Small /> : <Parts />}</LocaleProvider>, root);
window.__k2Mounted = true;
