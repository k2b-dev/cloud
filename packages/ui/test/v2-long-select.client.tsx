import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Combobox, Dialog, Field, Pane, Section, Select, type SelectOption, Table, Text, Workspace } from "../src/v2";
import type { LookupItem } from "../src/v2/list-query";

// Selects of every length: seven sites open as a plain list, eight open with a search at its top. `__k2Chosen` holds
// every choice as "field|values"; `__k2Grow` gives the growing select two more sites, also while its list is open.
// `data-scene` picks the page: the fields, one field at the end of the window, a dialog, a table or a Combobox.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Chosen?: string[];
    __k2Grow?: () => void;
    __k2Limits?: number[];
  }
}

const sites = ["Aachen", "Berlin", "Bremen", "Dresden", "Essen", "Freiburg", "Hamburg", "Köln", "Leipzig", "Mainz"];
const none: SelectOption = { value: "", label: "Kein Standort" };
const named = (count: number): SelectOption[] => sites.slice(0, count).map((label) => ({ value: label.toLowerCase(), label }));
const cities = [
  ...["Aachen", "Augsburg", "Berlin", "Bonn", "Bremen", "Dortmund", "Dresden", "Erfurt", "Essen", "Freiburg", "Göttingen", "Hamburg"],
  ...["Hannover", "Jena", "Kassel", "Kiel", "Köln", "Leipzig", "Lübeck", "Mainz", "München", "Münster", "Nürnberg", "Rostock", "Ulm"],
];
const kinds = ["Lager", "Werkstatt", "Laden", "Büro", "Archiv", "Messe", "Fuhrpark", "Atelier", "Versand", "Annahme"];
/** 250 places: ten kinds in 25 cities. */
const places: SelectOption[] = kinds.flatMap((kind, row) =>
  cities.map((city, column) => ({
    value: `p${row}-${column}`,
    label: `${kind} ${city}`,
    meta: row === 0 && column === 16 ? "Zentrale" : undefined,
  })),
);

window.__k2Chosen = [];
window.__k2Limits = [];
const note = (field: string) => (value: string | string[]) => window.__k2Chosen!.push(`${field}|${value}`);

const Fields = () => {
  const [site, setSite] = createSignal("berlin");
  const [place, setPlace] = createSignal("p0-20");
  const [areas, setAreas] = createSignal<string[]>([]);
  const [count, setCount] = createSignal(7);
  window.__k2Grow = () => setCount((now) => now + 2);
  return (
    <Section title="Auftrag">
      <Field label="Sieben" name="seven">
        <Select options={[none, ...named(7)]} value="" onChange={note("seven")} />
      </Field>
      <Field label="Acht" name="eight">
        <Select
          options={[none, ...named(8)]}
          value={site()}
          onChange={(value) => {
            note("eight")(value);
            setSite(value);
          }}
        />
      </Field>
      <Field label="Ohne Suche" name="plain">
        <Select search={false} options={named(8)} value="berlin" onChange={note("plain")} />
      </Field>
      <Field label="Ort" name="place">
        <Select
          options={places}
          value={place()}
          onChange={(value) => {
            note("place")(value);
            setPlace(value);
          }}
        />
      </Field>
      <Field label="Einsatzorte" name="areas">
        <Select
          multiple
          placeholder="Orte wählen"
          options={places}
          value={areas()}
          onChange={(values) => {
            note("areas")(values);
            setAreas(values);
          }}
        />
      </Field>
      <Field label="Wachsend" name="growing">
        <Select options={named(count())} placeholder="Standort wählen" onChange={note("growing")} />
      </Field>
    </Section>
  );
};

/** One field at the end of the window: its list opens above it. */
const Low = () => (
  <div style={{ position: "fixed", bottom: "24px", left: "24px", width: "200px" }}>
    <Select label="Ort" options={places} value="p0-20" onChange={note("place")} />
  </div>
);

const InDialog = () => {
  const [open, setOpen] = createSignal(false);
  return (
    <Section title="Aufträge">
      <Button onClick={() => setOpen(true)}>Neuer Auftrag</Button>
      <Dialog title="Neuer Auftrag" open={open()} onOpenChange={setOpen} foot={<Button variant="primary">Anlegen</Button>}>
        <Field label="Standort" name="site">
          <Select options={named(10)} placeholder="Standort wählen" onChange={note("dialog")} />
        </Field>
        <Text>Der Auftrag geht an die Werkstatt am Standort.</Text>
      </Dialog>
    </Section>
  );
};

type Order = { id: string; site: string; kind: string };
const InTable = () => {
  const [orders, setOrders] = createSignal<Order[]>([
    { id: "A-101", site: "berlin", kind: "lager" },
    { id: "A-102", site: "essen", kind: "laden" },
  ]);
  const save = (change: (order: Order, value: string) => Order) => async (row: Order, value: string) => {
    window.__k2Chosen!.push(`${row.id}|${value}`);
    setOrders((all) => all.map((order) => (order.id === row.id ? change(order, value) : order)));
  };
  return (
    <Table
      label="Aufträge"
      rows={orders()}
      rowKey={(row) => row.id}
      phone={(row) => ({ lines: [row.id, row.site] })}
      columns={[
        { id: "id", title: "Auftrag", cell: (row) => row.id },
        {
          id: "site",
          title: "Standort",
          cell: (row) => named(10).find(({ value }) => value === row.site)?.label,
          editor: { input: "select", options: named(10), value: (row) => row.site, save: save((order, site) => ({ ...order, site })) },
        },
        {
          id: "kind",
          title: "Art",
          cell: (row) => row.kind,
          editor: {
            input: "select",
            options: ["lager", "laden"],
            value: (row) => row.kind,
            save: save((order, kind) => ({ ...order, kind })),
          },
        },
      ]}
    />
  );
};

const Suggesting = () => {
  const [brand, setBrand] = createSignal("");
  const all: LookupItem[] = places.map(({ value, label }) => ({ value, label }));
  return (
    <Section title="Artikel">
      <Field label="Ort" name="brand" hint="Wie er auf dem Etikett steht">
        <Combobox
          value={brand()}
          placeholder="Ort"
          onChange={setBrand}
          load={async (query, { limit }) => {
            window.__k2Limits!.push(limit);
            return { items: all.filter((item) => item.label.toLowerCase().includes(query.toLowerCase())).slice(0, limit) };
          }}
        />
      </Field>
    </Section>
  );
};

const scenes = { fields: Fields, low: Low, dialog: InDialog, table: InTable, combobox: Suggesting };
export type Scene = keyof typeof scenes;

const root = document.getElementById("root");
if (!root) throw new Error("long select: #root is missing");
const Scene = scenes[root.dataset.scene as Scene];
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Aufträge">
          <Scene />
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
