import { createEffect, createSignal, onCleanup } from "solid-js";
import { Bar, ColumnMenu, createTableLayout, Pane, Table, type TableLayoutValue, Workspace } from "../src/v2";

export function TableLayoutFixture(props: { initial?: TableLayoutValue }) {
  const [sorts, setSorts] = createSignal(0);
  type Direction = "ascending" | "descending";
  const [direction, setDirection] = createSignal<Direction>("ascending");
  const [requested, request] = createSignal<Direction>();
  createEffect(() => {
    const next = requested();
    if (!next) return;
    const timer = setTimeout(() => {
      setDirection(next);
      request(undefined);
    }, 500);
    onCleanup(() => clearTimeout(timer));
  });
  const [selected, select] = createSignal<readonly string[]>([]);
  const layout = createTableLayout<string>({
    key: "stock",
    initial: props.initial,
    columns: [
      { id: "product", title: "Product", cell: (row) => row, width: { min: 180, default: 300 }, rest: true, hideable: false },
      { id: "owner", title: "Owner", cell: () => "Mira", width: { min: 120, default: 220 }, from: 820 },
      {
        id: "location",
        title: "Location",
        cell: () => "A-12",
        width: { min: 140, default: 160 },
        sort: {
          get direction() {
            return direction();
          },
          get pending() {
            return requested();
          },
          onSort() {
            setSorts((n) => n + 1);
            request((requested() ?? direction()) === "ascending" ? "descending" : "ascending");
          },
        },
      },
      { id: "status", title: "Status", cell: () => "Available", width: { min: 110, default: 150 }, hideable: false },
      { id: "amount", title: "Amount", cell: () => "240 €", align: "end", width: { min: 120, default: 150 }, from: 930 },
      { id: "note", title: "Note", cell: () => "A gift", from: 1600 },
    ],
  });
  return (
    <Workspace>
      <Pane label="Stock" status={<Bar start={`Sorts ${sorts()}`} end={<ColumnMenu layout={layout} />} />}>
        <Table
          label="Stock"
          columns={layout}
          rows={["Cabinet", "Writing desk"]}
          rowKey={(row) => row}
          group={() => ({ key: "stock", head: () => "Furniture", count: "2" })}
          select={{ selected: selected(), onChange: select, all: "All articles", row: (row) => row }}
          rowAction={(row) => ({ icon: "info-circle", label: row, onClick: () => {} })}
          phone={(row) => ({ lines: [row, "Available"] })}
        />
      </Pane>
    </Workspace>
  );
}
