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
  { text: "Coat rack, oiled oak, 180 × 40 cm", quantity: "1", unit: "pcs", price: "980.00", tax: "19%" },
  { text: "Bench with lid", quantity: "1", unit: "pcs", price: "260.00", tax: "19%", ai: ["text", "price"] },
  { text: "Wall hooks, brass", quantity: "", unit: "pcs", price: "14.50", tax: "19%" },
  { text: "On-site assembly", quantity: "3.5", unit: "h", price: "58.OO", tax: "19%" },
];
const longPositions: Position[] = [
  {
    text: "Coat rack, oiled oak, 180 × 40 cm, with twelve hooks, a hat shelf and a mirror in the middle. The edges are rounded, the back panel is ventilated, and all fittings can be adjusted without tools.",
    quantity: "1",
    unit: "pcs",
    price: "980.00",
    tax: "19%",
  },
  {
    text: "On-site assembly, including travel, floor protection and removal of the packaging",
    quantity: "3.5",
    unit: "h",
    price: "58.00",
    tax: "19%",
  },
];

const euro = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** A number as a person writes it ("1,460.00"); `undefined` where it is none. */
const number = (text: string) => {
  const value = text.trim().replaceAll(",", "");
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
const article = { quantity: "Quantity", price: "Price" };
/** What is the matter with a cell, in words of its own. */
const problem = (row: Position, field: "quantity" | "price") =>
  wrong(row, field)
    ? `${article[field]} “${row[field]}” is not a number.`
    : missing(row, field)
      ? `${article[field]} is missing.`
      : undefined;
const state = (row: Position, field: Field): RowBoxState | undefined => {
  if ((field === "quantity" || field === "price") && wrong(row, field)) return "error";
  if (missing(row, field)) return "missing";
  return row.ai?.includes(field) ? "ai" : undefined;
};

const newRow = (): Position => ({ text: "", quantity: "", unit: "pcs", price: "", tax: "19%" });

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
      <Input label={label} inputMode="decimal" align="end" value={row[field]} onInput={(value) => set(index(), field, value)} />
    ),
  });
  const columns: RowBoxColumn<Position>[] = [
    {
      label: "Description",
      state: (row) => state(row, "text"),
      cell: (row, index) => (
        <Input
          label="Description"
          multiline
          rows={1}
          placeholder="Description"
          value={row.text}
          onInput={(value) => set(index(), "text", value)}
        />
      ),
    },
    amount("quantity", "Qty"),
    {
      label: "Unit",
      width: 76,
      state: (row) => state(row, "unit"),
      cell: (row, index) => (
        <Select label="Unit" options={["pcs", "h", "m", "m²"]} value={row.unit} onChange={(value) => set(index(), "unit", value)} />
      ),
    },
    amount("price", "Price"),
    // comes from the offer's tax rate, so it cannot be changed here
    { label: "Tax", width: 56, align: "end", text: true, state: () => "locked", cell: (row) => row.tax },
    // follows from quantity and price, so a narrow row leaves it out
    { label: "Net", width: 80, align: "end", text: true, derived: true, cell: (row) => money(net(row)) },
    { label: "Gross", width: 84, align: "end", text: true, cell: (row) => money(gross(row)) },
  ];
  return (
    <RowBox
      label="Line items"
      rowName="Line item"
      empty="No line items yet."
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
          title="Workshop"
          icon="hammer"
          groups={[
            {
              items: [
                { label: "Quotes", icon: "file-invoice", current: true, count: 4 },
                { label: "Orders", icon: "clipboard-list", count: 34 },
                { label: "Customers", icon: "users", count: 412 },
              ],
            },
          ]}
        />
      }
      head={
        <Bar
          start={
            <RecordHead
              name="Coat rack with bench"
              mark={{ icon: "file-invoice", color: "#2563eb" }}
              ids={[{ label: "Quote", value: "QU-2611-018" }]}
            />
          }
          end={<Button variant="primary">Save</Button>}
        />
      }
    >
      <Pane.Split>
        <Pane label="Quote">
          <Section title="Line items" count={rows().length}>
            <Positions rows={initial()} onRows={setRows} />
          </Section>
        </Pane>
        <Pane label="Total" width={{ min: 240, default: 280 }}>
          <Section title="Total">
            {/* a calculation: the amounts at the end of one column, the sum strong under its line */}
            <Facts
              items={[
                { label: "Net", value: `€${euro.format(total())}` },
                { label: "VAT 19%", value: `€${euro.format(tax())}`, sign: "+" },
              ]}
              total={{ label: "Gross", value: `€${euro.format(total() + tax())}` }}
            />
          </Section>
        </Pane>
      </Pane.Split>
    </Workspace>
  );
}

// Every state at a first, a middle and a last cell: the picture of the part, not a screen.
const still: RowBoxState[] = ["ai", "missing", "error", "locked"];
const words = { ai: "filled in by AI", missing: "missing", error: "Error", locked: "locked" };
type Sample = { state: RowBoxState; place: number };
const sampleColumns: RowBoxColumn<Sample>[] = [
  ["Description", ""],
  ["Qty", "2"],
  ["Unit", "pcs"],
  ["Price", "14.50"],
  ["Tax", "19%"],
  ["Net", "29.00"],
  ["Gross", "34.51"],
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
    <Workspace head={<Bar start={<Text type="body">Line items, all states</Text>} />}>
      <Pane label="States">
        <Section
          title="States in every corner"
          summary="A state sits on its cell. A cell in a corner follows the inner rounding of the box."
        >
          <RowBox
            label="Cell states"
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
