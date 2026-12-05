// Recipe: an editor for rows of several fields (the positions of an offer) with `RowBox`. Each row is ONE box in field
// height; quiet vertical lines part the fields inside it, and space, never a line, parts the rows. A state (filled by
// AI, missing, wrong, locked) stands on its cell, never on the box. The editor follows the width of its column, not the
// window: below its columns' least widths the rows stack in floors. The controls in its cells are the real `Input` and `Select`;
// each finds its cell as its field, so it needs no `Field`.

import {
  Bar,
  Button,
  Facts,
  Input,
  Nav,
  Pane,
  RecordHead,
  RowBox,
  type RowBoxColumn,
  type RowBoxState,
  Section,
  Select,
  Text,
  Workspace,
} from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { createStore, produce, unwrap } from "solid-js/store";

type Field = "text" | "quantity" | "unit" | "price";
type Position = Record<Field, string> & { tax: string; ai?: readonly Field[] };

const positions: Position[] = [
  { text: "Garderobe, Eiche geölt, 180 × 40 cm", quantity: "1", unit: "Stück", price: "980,00", tax: "19 %" },
  { text: "Sitzbank mit Klappe", quantity: "1", unit: "Stück", price: "260,00", tax: "19 %", ai: ["text", "price"] },
  { text: "Wandhaken, Messing", quantity: "", unit: "Stück", price: "14,50", tax: "19 %" },
  { text: "Montage vor Ort", quantity: "3,5", unit: "Std.", price: "58,OO", tax: "19 %" },
];
const longPositions: Position[] = [
  {
    text: "Garderobe, Eiche geölt, 180 × 40 cm, mit zwölf Haken, Hutablage und einem Spiegel in der Mitte. Die Kanten sind gerundet, die Rückwand ist belüftet, und alle Beschläge lassen sich ohne Werkzeug nachstellen.",
    quantity: "1",
    unit: "Stück",
    price: "980,00",
    tax: "19 %",
  },
  {
    text: "Montage vor Ort, einschließlich Anfahrt, Schutz der Böden und Abtransport der Verpackung",
    quantity: "3,5",
    unit: "Std.",
    price: "58,00",
    tax: "19 %",
  },
];

const euro = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** A number as a person writes it ("1.460,00"); `undefined` where it is none. */
const number = (text: string) => {
  const value = text.trim().replaceAll(".", "").replace(",", ".");
  return /^\d+(\.\d+)?$/.test(value) ? Number(value) : undefined;
};
const net = (row: Position) => {
  const quantity = number(row.quantity);
  const price = number(row.price);
  return quantity === undefined || price === undefined ? undefined : Math.round(quantity * price * 100) / 100;
};
const money = (value: number | undefined) => (value === undefined ? "–" : euro.format(value));
const gross = (row: Position) => {
  const value = net(row);
  return value === undefined ? undefined : Math.round(value * 119) / 100;
};
/** What a person typed that is no number. */
const wrong = (row: Position, field: "quantity" | "price") => row[field] !== "" && number(row[field]) === undefined;
const missing = (row: Position, field: Field) => row.text !== "" && row[field] === "";
const article = { quantity: "Die Menge", price: "Der Preis" };
/** What is the matter with a cell, in words of its own. */
const problem = (row: Position, field: "quantity" | "price") =>
  wrong(row, field) ? `${article[field]} „${row[field]}“ ist keine Zahl.` : missing(row, field) ? `${article[field]} fehlt.` : undefined;
const state = (row: Position, field: Field): RowBoxState | undefined => {
  if ((field === "quantity" || field === "price") && wrong(row, field)) return "error";
  if (missing(row, field)) return "missing";
  return row.ai?.includes(field) ? "ai" : undefined;
};

const newRow = (): Position => ({ text: "", quantity: "", unit: "Stück", price: "", tax: "19 %" });

function Positions(props: { rows: Position[]; onRows: (rows: Position[]) => void }) {
  const [rows, setRows] = createStore<Position[]>(props.rows.map((row) => ({ ...row })));
  const changed = () => props.onRows(rows.map((row) => ({ ...row })));
  const update = (change: (list: Position[]) => void) => {
    setRows(produce(change));
    changed();
  };
  const set = (index: number, field: Field, value: string) => {
    setRows(index, (row) => ({ ...row, [field]: value, ai: row.ai?.filter((each) => each !== field) }));
    changed();
  };
  const amount = (field: "quantity" | "price", label: string): RowBoxColumn<Position> => ({
    label,
    width: field === "quantity" ? 56 : 84,
    align: "end",
    required: true,
    state: (row) => state(row, field),
    problem: (row) => problem(row, field),
    // no placeholder: the column's head (or, stacked, the cell's label) names an amount, and a narrow cell has no
    // room for a word in it
    cell: (row, index) => (
      <Input
        label={label}
        inputMode="decimal"
        align="end"
        value={row[field]}
        onInput={(value) => set(index(), field, value)}
      />
    ),
  });
  const columns: RowBoxColumn<Position>[] = [
    {
      label: "Beschreibung",
      state: (row) => state(row, "text"),
      cell: (row, index) => (
        <Input
          label="Beschreibung"
          multiline
          rows={1}
          placeholder="Beschreibung"
          value={row.text}
          onInput={(value) => set(index(), "text", value)}
        />
      ),
    },
    amount("quantity", "Menge"),
    {
      label: "Einheit",
      width: 76,
      state: (row) => state(row, "unit"),
      cell: (row, index) => (
        <Select label="Einheit" options={["Stück", "Std.", "m", "m²"]} value={row.unit} onChange={(value) => set(index(), "unit", value)} />
      ),
    },
    amount("price", "Preis"),
    // comes from the offer's tax rate, so it cannot be changed here
    { label: "Steuer", width: 56, align: "end", text: true, state: () => "locked", cell: (row) => row.tax },
    // follows from quantity and price, so a narrow row leaves it out
    { label: "Netto", width: 80, align: "end", text: true, derived: true, cell: (row) => money(net(row)) },
    { label: "Brutto", width: 84, align: "end", text: true, cell: (row) => money(gross(row)) },
  ];
  return (
    <RowBox
      label="Positionen"
      rowName="Position"
      empty="Noch keine Position."
      columns={columns}
      rows={rows}
      onAdd={() => update((list) => list.push(newRow()))}
      onRemove={(index) => update((list) => list.splice(index, 1))}
      onRestore={(index, row) => update((list) => list.splice(index, 0, unwrap(row)))}
      onMove={(from, to) => update((list) => list.splice(to, 0, ...list.splice(from, 1)))}
    />
  );
}

type Props = { rows?: Position[]; long?: boolean };

export default function OfferPositions(props: Props) {
  const initial = () => props.rows ?? (props.long ? longPositions : positions);
  const [rows, setRows] = createSignal(initial());
  const total = () => rows().reduce((sum, row) => sum + (net(row) ?? 0), 0);
  const tax = () => Math.round(total() * 19) / 100;
  return (
    <Workspace
      sidebar={
        <Nav
          title="Werkstatt"
          icon="hammer"
          groups={[
            {
              items: [
                { label: "Angebote", icon: "file-invoice", current: true, count: 4 },
                { label: "Aufträge", icon: "clipboard-list", count: 34 },
                { label: "Kunden", icon: "users", count: 412 },
              ],
            },
          ]}
        />
      }
      head={
        <Bar
          start={
            <RecordHead
              name="Garderobe mit Bank"
              mark={{ icon: "file-invoice", color: "#2563eb" }}
              ids={[{ label: "Angebot", value: "AN-2611-018" }]}
            />
          }
          end={<Button variant="primary">Speichern</Button>}
        />
      }
    >
      <Pane.Split>
        <Pane label="Angebot">
          <Section title="Positionen" count={rows().length}>
            <Positions rows={initial()} onRows={setRows} />
          </Section>
        </Pane>
        <Pane label="Summe" width={{ min: 240, default: 280 }}>
          <Section title="Summe">
            {/* a calculation: the amounts at the end of one column, the sum strong under its line */}
            <Facts
              items={[
                { label: "Netto", value: `${euro.format(total())} €` },
                { label: "Umsatzsteuer 19 %", value: `${euro.format(tax())} €`, sign: "+" },
              ]}
              total={{ label: "Brutto", value: `${euro.format(total() + tax())} €` }}
            />
          </Section>
        </Pane>
      </Pane.Split>
    </Workspace>
  );
}

// Every state at a first, a middle and a last cell: the picture of the part, not a screen.
const still: RowBoxState[] = ["ai", "missing", "error", "locked"];
const words = { ai: "von der KI gefüllt", missing: "fehlt", error: "Fehler", locked: "gesperrt" };
type Sample = { state: RowBoxState; place: number };
const sampleColumns: RowBoxColumn<Sample>[] = [
  ["Beschreibung", ""],
  ["Menge", "2"],
  ["Einheit", "Stück"],
  ["Preis", "14,50"],
  ["Steuer", "19 %"],
  ["Netto", "29,00"],
  ["Brutto", "34,51"],
].map(([label, value], at) => ({
  label: label!,
  width: at === 0 ? 140 : 72,
  align: at === 0 || at === 2 ? undefined : ("end" as const),
  text: true,
  state: (row: Sample) => (row.place === at ? row.state : undefined),
  cell: (row: Sample) => (at === 0 ? words[row.state] : value),
}));
function StateSheet() {
  return (
    <Workspace head={<Bar start={<Text type="body">Positionen, alle Zustände</Text>} />}>
      <Pane label="Zustände">
        <Section
          title="Zustände an jeder Ecke"
          summary="Ein Zustand steht an der Zelle; eine Zelle an einer Ecke trägt die innere Rundung des Kastens."
        >
          <RowBox
            label="Zustände der Zellen"
            columns={sampleColumns}
            rows={still.flatMap((state) => [0, 3, 6].map((place) => ({ state, place })))}
          />
        </Section>
      </Pane>
    </Workspace>
  );
}

// The states Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  "long texts": () => <OfferPositions long />,
  "one row": () => <OfferPositions rows={positions.slice(1, 2)} />,
  empty: () => <OfferPositions rows={[]} />,
  cells: () => <StateSheet />,
};
