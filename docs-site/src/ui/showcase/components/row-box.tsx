import { Input, RowBox } from "@k2b/ui/v2";
import { createStore, produce } from "solid-js/store";
import { showcase } from "../showcase";

type Item = { text: string; quantity: string; price: string };

const isNumber = (value: string) => /^\d+(\.\d+)?$/.test(value);
const stateOf = (value: string) => (value === "" ? "missing" : isNumber(value) ? undefined : "error");
const total = (item: Item) =>
  isNumber(item.quantity) && isNumber(item.price) ? (Number(item.quantity) * Number(item.price)).toFixed(2) : "–";

export default showcase(RowBox<Item>, {
  lead: "Edits a list of things with several fields each, such as the items of a quote.",
  start: { rows: "filled", move: true, remove: true, add: true, ai: false, locked: false },
  options: [
    { name: "rows", values: { filled: "Filled", wrong: "Wrong values", empty: "Empty" } },
    { name: "move", label: "Can be moved" },
    { name: "remove", label: "Can be removed" },
    { name: "add", label: "Can be added" },
    { name: "ai", label: "Filled by the assistant" },
    { name: "locked", label: "Locked column" },
  ],
  variants: {
    Standard: {},
    "Wrong and missing": { rows: "wrong" },
    "Filled by the assistant": { ai: true },
    "Locked column": { locked: true },
    "Fixed rows": { move: false, remove: false, add: false },
    Empty: { rows: "empty" },
  },
  place: "card",
  height: 300,
  example: (p) => {
    const [items, setItems] = createStore<Item[]>(
      p.rows === "empty"
        ? []
        : [
            { text: "Coat rack, oiled oak", quantity: p.rows === "wrong" ? "" : "2", price: "980.00" },
            { text: "On-site assembly", quantity: "3.5", price: p.rows === "wrong" ? "58,OO" : "58.00" },
          ],
    );
    return (
      <RowBox
        label="Line items"
        rowName="Line item"
        empty="No line items yet."
        rows={items}
        columns={[
          {
            label: "Description",
            state: p.ai ? () => "ai" : undefined,
            cell: (item, index) => <Input value={item.text} onInput={(text) => setItems(index(), "text", text)} />,
          },
          {
            label: "Quantity",
            align: "end",
            required: true,
            state: (item) => stateOf(item.quantity),
            problem: (item) => `Quantity “${item.quantity}” is not a number.`,
            cell: (item, index) => (
              <Input value={item.quantity} inputMode="decimal" align="end" onInput={(value) => setItems(index(), "quantity", value)} />
            ),
          },
          {
            label: "Price",
            align: "end",
            required: true,
            state: (item) => stateOf(item.price),
            problem: (item) => `Price “${item.price}” is not a number.`,
            cell: (item, index) => (
              <Input value={item.price} inputMode="decimal" align="end" onInput={(value) => setItems(index(), "price", value)} />
            ),
          },
          ...(p.locked
            ? [{ label: "Tax", width: 56, align: "end" as const, text: true, state: () => "locked" as const, cell: () => "19%" }]
            : []),
          { label: "Total", align: "end", text: true, derived: true, cell: total },
        ]}
        onAdd={p.add ? () => setItems(items.length, { text: "", quantity: "", price: "" }) : undefined}
        onRemove={p.remove ? (index) => setItems(produce((list) => void list.splice(index, 1))) : undefined}
        onRestore={p.remove ? (index, item) => setItems(produce((list) => void list.splice(index, 0, item))) : undefined}
        onMove={p.move ? (from, to) => setItems(produce((list) => void list.splice(to, 0, ...list.splice(from, 1)))) : undefined}
      />
    );
  },
});
