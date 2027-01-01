import { createSignal, For, type JSX } from "solid-js";
import { Bar, type Column, createTableLayout, Pane, Table, type TableLayoutValue, Workspace } from "../src/v2";

// Tables for the line between two headings and for the column that takes the free width
// (src/v2/table-lines.browser.test.ts). All names are invented.

export type LinesScene = "rules" | "plain" | "personal" | "long" | "wide";
export type LinesSnapshot = { scene: LinesScene; initial?: TableLayoutValue };

type Order = { id: string; customer: string; place: string; amount: string };
const customers = ["Northwind Studio", "Blue Harbor Books", "Maple and Stone"];
export const orders = (count: number): Order[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `A-${100 + index}`,
    customer: customers[index % 3] ?? "",
    place: `Shelf ${index % 12}`,
    amount: `${(index + 1) * 12} €`,
  }));

type Extra = Pick<Column<Order>, "width" | "rest" | "wrap" | "from" | "sort">;
const order = (extra: Extra = {}): Column<Order> => ({ title: "Order", cell: (row) => row.id, ...extra });
const customer = (extra: Extra = {}): Column<Order> => ({ title: "Customer", cell: (row) => row.customer, ...extra });
const place = (extra: Extra = {}): Column<Order> => ({ title: "Place", cell: (row) => row.place, ...extra });
const amount = (extra: Extra = {}): Column<Order> => ({ title: "Amount", cell: (row) => row.amount, align: "end", ...extra });

/** One table for each way an application names, or does not name, the column that takes the free width. */
const rules: Record<string, readonly Column<Order>[]> = {
  "names none": [
    order({ width: { min: 80, default: 120 } }),
    customer({ width: { min: 100, default: 200 } }),
    amount({ width: { min: 60, default: 90 } }),
  ],
  "names one": [
    order({ width: { min: 80, default: 120 } }),
    customer({ width: { min: 100, default: 200 }, rest: true }),
    amount({ width: { min: 60, default: 90 } }),
  ],
  wraps: [order({ width: { min: 80, default: 120 } }), customer({ wrap: true }), amount({ width: { min: 60, default: 90 } })],
  "first is fixed": [
    order({ width: { fixed: 120 } }),
    customer({ width: { min: 100, default: 200 } }),
    amount({ width: { min: 60, default: 90 } }),
  ],
  "all are fixed": [order({ width: { fixed: 120 } }), customer({ width: { fixed: 200 } }), amount({ width: { fixed: 90 } })],
  "first leaves": [
    order({ width: { min: 80, default: 120 }, from: 800 }),
    customer({ width: { min: 100, default: 200 } }),
    amount({ width: { min: 60, default: 90 } }),
  ],
  "named one leaves": [
    order({ width: { min: 80, default: 120 } }),
    customer({ width: { min: 100, default: 200 }, rest: true, from: 800 }),
    amount({ width: { min: 60, default: 90 } }),
  ],
  "declares nothing": [order(), customer(), place(), amount()],
  "small last": [
    order({ width: { min: 80, default: 120 } }),
    customer({ width: { min: 100, default: 200 } }),
    amount({ width: { min: 20, default: 30 } }),
  ],
  "last leaves": [
    order({ width: { min: 80, default: 120 } }),
    customer({ width: { min: 20, default: 30 } }),
    amount({ width: { min: 60, default: 90 }, from: 800 }),
  ],
};

export function LinesFixture(props: LinesSnapshot) {
  const [sorts, setSorts] = createSignal<readonly string[]>([]);
  const [rows, setRows] = createSignal(orders(props.scene === "long" ? 2000 : 24));
  const [without, setWithout] = createSignal<string>();
  if (typeof window !== "undefined")
    Object.assign(window, { __lines: { rows: (count: number) => setRows(orders(count)), without: setWithout } });
  const sort = (title: string) => ({ onSort: () => setSorts((list) => [...list, title]) });
  const columns = (): Column<Order>[] =>
    [
      order({ width: { min: 120, default: 240 }, sort: sort("Order") }),
      customer({ width: { min: 80, default: 200 }, sort: sort("Customer") }),
      { title: "No", width: { min: 52, default: 52 }, cell: () => "4", sort: sort("No") },
      place({ width: { min: 90, default: 160 }, sort: sort("Place") }),
      amount({ width: { min: 52, default: 110 }, sort: sort("Amount") }),
    ].filter((column) => column.title !== without());
  const groups = (row: Order) => ({ key: row.place, head: () => row.place });
  const layout = createTableLayout<Order>({
    key: "lines",
    initial: props.initial,
    columns: [
      { id: "order", ...order({ width: { min: 120, default: 240 } }), hideable: false },
      { id: "customer", ...customer({ width: { min: 80, default: 200 }, sort: sort("Customer") }) },
      { id: "place", ...place({ width: { min: 90, default: 160 }, from: 900 }) },
      { id: "amount", ...amount({ width: { min: 60, default: 110 } }) },
    ],
  });
  const scene = (): JSX.Element => {
    if (props.scene === "rules")
      return (
        <For each={Object.entries(rules)}>
          {([label, list]) => <Table label={label} rows={orders(1)} rowKey={(row) => row.id} columns={list} />}
        </For>
      );
    if (props.scene === "personal") return <Table label="Orders" rows={rows()} rowKey={(row) => row.id} columns={layout} />;
    return (
      <Table
        label="Orders"
        rows={rows()}
        rowKey={(row) => row.id}
        columns={columns()}
        open={(row) => ({ href: `#${row.id}` })}
        sticky={props.scene === "long" || props.scene === "wide"}
        virtual={props.scene === "long" ? {} : undefined}
        group={props.scene === "plain" ? groups : undefined}
      />
    );
  };
  return (
    <Workspace>
      <Pane label="Orders" status={<Bar start={`Sorted: ${sorts().join(", ") || "never"}`} />}>
        {scene()}
      </Pane>
    </Workspace>
  );
}
