import { createSignal, For, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { type EmptyProps, Illustration, List, Pane, Row, Table, VirtualList, Workspace } from "../src/v2";

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** Which page the test opens: the small lists and tables, a virtual list, a virtual table, or a phone table. */
    __rowFocusScene?:
      | "main"
      | "virtual"
      | "virtual-plain"
      | "table-virtual"
      | "phone-virtual"
      | "phone-paging"
      | "unkeyed-virtual"
      | "unkeyed-paging"
      | "moves"
      | "copies"
      | "copies-virtual"
      | "copies-paging";
    /** Takes rows away at once, as a delete, a filter or a live update does. */
    __rowFocus?: (list: Lists, keys: string[]) => void;
    /** Loads the vessels again as new, equal objects, without the one named, as a refresh after a delete does. */
    __rowFocusCopies?: (without?: string) => void;
    /** Switches the words the app draws in its rows ("Löschen" or "Delete"). */
    __rowFocusLanguage?: (language: "de" | "en") => void;
    /** How many pages the paging table loaded. */
    __rowFocusPages?: number;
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
  receipts: createSignal(["Angebot", "Löschen", "Mahnung"]),
  orders: createSignal(["Angebot", "Rechnung"]),
  plain: createSignal(["A", "B", "C", "D"]),
  notes: createSignal(["Eins", "Zwei", "Drei"]),
  pieces: createSignal(["Eiche", "Buche", "Ahorn"]),
  media: createSignal(["Foto", "Video", "Ton"]),
  jottings: createSignal(many("Notiz")),
  // the first of two pages; the second comes when the list reaches its end
  paged: createSignal(many("Artikel").slice(0, 60)),
};
type Lists = keyof typeof signals;
const rows = (list: Lists) => signals[list][0]();
const remove = (list: Lists, keys: string[]) => signals[list][1]((now) => now.filter((row) => !keys.includes(row)));
window.__rowFocus = remove;
const [language, setLanguage] = createSignal<"de" | "en">("de");
window.__rowFocusLanguage = setLanguage;
const [more, setMore] = createSignal(true);
const [loadingMore, setLoadingMore] = createSignal(false);
window.__rowFocusPages = 1;
const paging = {
  hasMore: more,
  loadingMore,
  error: () => null,
  loadMore: async () => {
    setLoadingMore(true);
    await new Promise((done) => setTimeout(done, 50));
    signals.paged[1]((now) => [...now, ...many("Artikel").slice(60)]);
    setMore(false);
    setLoadingMore(false);
    window.__rowFocusPages = 2;
  },
};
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
const phoneTable = (paged: boolean) => (
  <Table
    label="Lager"
    rows={rows(paged ? "paged" : "stock")}
    rowKey={(row) => row}
    open={(row) => ({ href: `#${row}` })}
    phone={(row) => ({ lines: [row, "Lager Nord"] })}
    virtual={paged ? undefined : { restoreKey: "row-focus-phone" }}
    paging={paged ? paging : undefined}
    columns={[{ title: "Name", cell: (row) => row }]}
  />
);
// without `rowKey`: a row is known by its place only
const unkeyed = (windowed: "virtual" | "paging") => (
  <Table
    label="Ohne Schlüssel"
    rows={rows("plain")}
    open={(row) => ({ href: `#${row}` })}
    virtual={windowed === "virtual" ? { restoreKey: "row-focus-unkeyed" } : undefined}
    paging={
      windowed === "paging" ? { hasMore: () => false, loadingMore: () => false, error: () => null, loadMore: async () => {} } : undefined
    }
    columns={[
      { title: "Name", cell: (row) => row },
      { title: "Tat", cell: (row) => button("plain", row) },
    ]}
  />
);
// rows as objects without `rowKey`, which a refresh loads again as equal copies
type Vessel = { name: string };
const [vessels, setVessels] = createSignal<Vessel[]>(["Kiste", "Korb", "Kanne", "Krug"].map((name) => ({ name })));
window.__rowFocusCopies = (without) => setVessels((now) => now.filter((each) => each.name !== without).map((each) => ({ ...each })));
const copies = (windowed?: "virtual" | "paging") => (
  <Table
    label="Gefäße"
    rows={vessels()}
    open={(row) => ({ href: `#${row.name}` })}
    virtual={windowed === "virtual" ? { restoreKey: "row-focus-copies" } : undefined}
    paging={
      windowed === "paging" ? { hasMore: () => false, loadingMore: () => false, error: () => null, loadMore: async () => {} } : undefined
    }
    columns={[
      { title: "Name", cell: (row) => row.name },
      { title: "Tat", cell: () => <button type="button">Löschen</button> },
    ]}
  />
);
// A move that draws the rows anew as new objects and puts the focus back on the moved row's button in its own update,
// after the change (as Venue's sections do).
const [sections, setSections] = createSignal(["Anfang", "Mitte", "Ende"].map((name) => ({ name })));
const moveDown = (name: string) => {
  const names = sections().map((each) => each.name);
  const at = names.indexOf(name);
  if (at < 0 || at >= names.length - 1) return;
  [names[at], names[at + 1]] = [names[at + 1] ?? name, name];
  setSections(names.map((each) => ({ name: each })));
  // only where the move took the focus away, as Venue does
  queueMicrotask(() => {
    if (document.activeElement === document.body) document.querySelector<HTMLElement>(`button[aria-label="Nach unten: ${name}"]`)?.focus();
  });
};
// an icon button named by an element beside it (`aria-labelledby`), as a row's symbol deeds are
const icon = (row: string, words: string, onClick?: () => void) => [
  <span id={`${row}-${words}`} hidden>
    {words}
  </span>,
  <button type="button" aria-labelledby={`${row}-${words}`} onClick={onClick}>
    <span class="ti" />
  </button>,
];
const words = { de: { delete: "Löschen", edit: "Bearbeiten" }, en: { delete: "Delete", edit: "Edit" } };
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
      {furniture("emptied", { empty: { illustration: <Illustration name="inbox" />, text: "Die Ablage ist leer." } })}
      {/* the row "Löschen" opens with a button named by its first cell, "Löschen", like the deed beside it */}
      <Table
        label="Belege"
        rows={rows("receipts")}
        rowKey={(row) => row}
        open={() => ({ onOpen: () => {} })}
        columns={[
          { title: "Name", cell: (row) => row },
          { title: "Tat", cell: (row) => button("receipts", row) },
        ]}
      />
      {/* words the app draws, in the page's language: "Rechnung" has "Bearbeiten" where "Angebot" has "Löschen" */}
      <List label="Aufträge">
        <For each={rows("orders")}>
          {(name) => {
            const del = (
              <button type="button" onClick={() => remove("orders", [name])}>
                {words[language()].delete}
              </button>
            );
            const edit = <button type="button">{words[language()].edit}</button>;
            return <Row lines={[name]} href={`#${name}`} end={name === "Angebot" ? del : [edit, del]} />;
          }}
        </For>
      </List>
      {/* rows that open nothing: two deeds of one name in each row of the list, a deed named by its row in the table */}
      <List label="Notizen">
        <For each={rows("notes")}>{(name) => <Row lines={[name]} end={[button("notes", name), button("notes", name)]} />}</For>
      </List>
      <Table
        label="Hölzer"
        rows={rows("pieces")}
        rowKey={(row) => row}
        columns={[
          { title: "Name", cell: (row) => row },
          { title: "Tat", cell: (row) => button("pieces", row, `${row} entfernen`) },
        ]}
      />
      {/* symbol deeds: "Foto" has [Löschen], "Video" has [Bearbeiten, Löschen], "Ton" has [Bearbeiten] */}
      <List label="Medien">
        <For each={rows("media")}>
          {(name) => {
            const del = icon(name, "Löschen", () => remove("media", [name]));
            const edit = icon(name, "Bearbeiten");
            return <Row lines={[name]} href={`#${name}`} end={name === "Foto" ? del : name === "Video" ? [...edit, ...del] : edit} />;
          }}
        </For>
      </List>
    </>
  ),
  moves: () => (
    <List label="Abschnitte">
      <For each={sections()}>
        {(section) => (
          <Row
            lines={[section.name]}
            href={`#${section.name}`}
            end={
              <button type="button" aria-label={`Nach unten: ${section.name}`} onClick={() => moveDown(section.name)}>
                Nach unten
              </button>
            }
          />
        )}
      </For>
    </List>
  ),
  copies: () => copies(),
  "copies-virtual": () => copies("virtual"),
  "copies-paging": () => copies("paging"),
  "unkeyed-virtual": () => unkeyed("virtual"),
  "unkeyed-paging": () => unkeyed("paging"),
  virtual: () => (
    <VirtualList
      label="Einträge"
      items={rows("virtual")}
      rowKey={(row) => row}
      restoreKey="row-focus"
      row={(row) => <Row lines={[row()]} href={`#${row()}`} action={deed("virtual", row())} />}
    />
  ),
  // rows that open nothing in a window, each with two deeds of one name
  "virtual-plain": () => (
    <VirtualList
      label="Notizen"
      items={rows("jottings")}
      rowKey={(row) => row}
      restoreKey="row-focus-plain"
      row={(row) => <Row lines={[row()]} end={[button("jottings", row()), button("jottings", row())]} />}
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
