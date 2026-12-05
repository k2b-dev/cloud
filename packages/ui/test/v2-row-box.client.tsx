import { createStore, produce } from "solid-js/store";
import { render } from "solid-js/web";
import { Bar, Input, Pane, RowBox, type RowBoxColumn, Section, Select, Text, Workspace } from "../src/v2";

// RowBox at its worst (src/v2/row-box.browser.test.ts): seven fields with long labels, a text without a break, an
// amount of eight figures, a wrong and a missing cell, a locked one, and an empty editor beside it.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

type Line = { text: string; quantity: string; unit: string; price: string; tax: string; net: string; gross: string };
const lines: Line[] = [
  {
    text: "Garderobe aus geölter Eiche mit zwölf Haken, Hutablage, Spiegel und einer Sitzbank, deren Klappe sich mit einem Finger öffnen lässt",
    quantity: "1",
    unit: "Stück",
    price: "12.345.678,90",
    tax: "19 %",
    net: "12.345.678,90",
    gross: "14.691.357,89",
  },
  {
    text: "Donaudampfschifffahrtsgesellschaftskapitänsmützenhalterung",
    quantity: "zwei",
    unit: "Std.",
    price: "58,00",
    tax: "19 %",
    net: "–",
    gross: "–",
  },
  { text: "Wandhaken", quantity: "", unit: "m²", price: "", tax: "7 %", net: "–", gross: "–" },
];

function Worst() {
  const [rows, setRows] = createStore(lines.map((line) => ({ ...line })));
  const input =
    (field: "text" | "quantity" | "price", label: string, end = false) =>
    (row: Line, index: () => number) => (
      <Input
        label={label}
        multiline={field === "text"}
        rows={1}
        align={end ? "end" : undefined}
        value={row[field]}
        onInput={(value) => setRows(index(), field, value)}
      />
    );
  const columns: RowBoxColumn<Line>[] = [
    { label: "Beschreibung der Leistung oder des Artikels", cell: input("text", "Beschreibung") },
    {
      label: "Menge in Einheiten",
      width: 56,
      align: "end",
      required: true,
      state: (row) => (row.quantity === "" ? "missing" : /^\d+$/.test(row.quantity) ? undefined : "error"),
      problem: (row) =>
        row.quantity === "" ? "Die Menge fehlt." : /^\d+$/.test(row.quantity) ? undefined : `Die Menge „${row.quantity}“ ist keine Zahl.`,
      cell: input("quantity", "Menge", true),
    },
    {
      label: "Einheit der Menge",
      width: 76,
      state: (row) => (row.unit === "Std." ? "ai" : undefined),
      cell: (row, index) => (
        <Select label="Einheit" options={["Stück", "Std.", "m²"]} value={row.unit} onChange={(value) => setRows(index(), "unit", value)} />
      ),
    },
    {
      label: "Einzelpreis netto in Euro",
      // an amount of eight figures: the room its longest value needs
      width: 120,
      align: "end",
      state: (row) => (row.price === "" ? "missing" : undefined),
      problem: (row) => (row.price === "" ? "Der Preis fehlt." : undefined),
      cell: input("price", "Preis", true),
    },
    { label: "Umsatzsteuersatz", width: 56, align: "end", text: true, state: () => "locked", cell: (row) => row.tax },
    { label: "Nettobetrag der Position", width: 120, align: "end", text: true, derived: true, cell: (row) => row.net },
    { label: "Bruttobetrag der Position", width: 120, align: "end", text: true, cell: (row) => row.gross },
  ];
  return (
    <RowBox
      label="Positionen"
      rowName="Position"
      columns={columns}
      rows={rows}
      onAdd={() => setRows(produce((list) => list.push({ ...lines[2]!, text: "" })))}
      onRemove={(index) => setRows(produce((list) => list.splice(index, 1)))}
      onMove={(from, to) => setRows(produce((list) => list.splice(to, 0, ...list.splice(from, 1))))}
    />
  );
}

function Accounts() {
  const [rows, setRows] = createStore<{ iban: string; bic: string }[]>([]);
  return (
    <RowBox
      label="Bankkonten"
      rowName="Konto"
      empty="Noch kein Konto."
      columns={[
        {
          label: "IBAN",
          cell: (row, index) => <Input label="IBAN" value={row.iban} onInput={(value) => setRows(index(), "iban", value)} />,
        },
        { label: "BIC", cell: (row, index) => <Input label="BIC" value={row.bic} onInput={(value) => setRows(index(), "bic", value)} /> },
      ]}
      rows={rows}
      onAdd={() => setRows(produce((list) => list.push({ iban: "", bic: "" })))}
    />
  );
}

// A Select as the last control of the last row: Enter opens it, it never adds a row.
function Phones() {
  const [rows, setRows] = createStore([{ number: "+49 30 1234567", kind: "Mobil" }]);
  return (
    <RowBox
      label="Telefonnummern"
      rowName="Nummer"
      columns={[
        {
          label: "Nummer",
          cell: (row, index) => <Input label="Nummer" value={row.number} onInput={(value) => setRows(index(), "number", value)} />,
        },
        {
          label: "Art",
          width: 96,
          cell: (row, index) => (
            <Select label="Art" options={["Mobil", "Festnetz"]} value={row.kind} onChange={(value) => setRows(index(), "kind", value)} />
          ),
        },
      ]}
      rows={rows}
      onAdd={() => setRows(produce((list) => list.push({ number: "", kind: "Mobil" })))}
    />
  );
}

// Rows can only be removed: after the last one goes, the editor itself keeps the focus.
function Ids() {
  const [rows, setRows] = createStore([{ value: "DE123456789" }]);
  return (
    <RowBox
      label="Kennungen"
      rowName="Kennung"
      columns={[{ label: "Kennung", text: true, cell: (row) => row.value }]}
      rows={rows}
      onRemove={(index) => setRows(produce((list) => list.splice(index, 1)))}
    />
  );
}

render(
  () => (
    <Workspace head={<Bar start={<Text type="body">Angebot</Text>} />}>
      <Pane label="Angebot">
        <Section title="Positionen">
          <Worst />
        </Section>
        <Section title="Bankkonten">
          <Accounts />
        </Section>
        <Section title="Telefonnummern">
          <Phones />
        </Section>
        <Section title="Kennungen">
          <Ids />
        </Section>
      </Pane>
    </Workspace>
  ),
  document.getElementById("root")!,
);
window.__k2Mounted = true;
