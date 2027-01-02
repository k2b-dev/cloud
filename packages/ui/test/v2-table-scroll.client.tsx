import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Pane, Table, type TableColumn, Workspace } from "../src/v2";

// A long table for the scroll comparison (table-scroll-benchmark.test-fixture.ts) and for the count of styled elements
// (src/v2/table-restyle.browser.test.ts). The comparison also builds it with the sources of an older release, so the
// kinds "plain" and "groups" use only what that release has. All names are invented.

export type TableScene = {
  /** A column of text, groups with chosen rows, the "…" in each row, or two actions or the same place as text in each row. */
  kind: "plain" | "groups" | "menu" | "actions" | "text";
  rows: number;
};
type Order = { id: string; name: string; customer: string; index: number };

declare global {
  interface Window {
    __tableScene: TableScene;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("table scroll: #root is missing");
const { kind, rows: count } = window.__tableScene;
const names = ["Oak shelf", "Walnut table", "Ash bench", "Maple chair", "Pine door", "Birch frame", "Cedar box", "Elm desk"];
const customers = ["Northwind Studio", "Blue Harbor Books", "Maple and Stone", "Lakeside School"];
const rows = Array.from(
  { length: count },
  (_, index): Order => ({
    id: `o${index}`,
    name: `${names[index % names.length]} ${index}`,
    customer: customers[index % customers.length]!,
    index,
  }),
);
const text: TableColumn<Order>[] = [
  { title: "Order", cell: (row) => row.name, width: { min: 140, default: 240 } },
  { title: "Customer", cell: (row) => row.customer, width: { min: 120, default: 180 } },
];
const none = () => undefined;
// pressing "Approve" shows the running state in that one cell
const [running, setRunning] = createSignal<string>();
const third: Partial<Record<TableScene["kind"], TableColumn<Order>>> = {
  text: { title: "Decision", cell: () => "Waiting for approval", width: { min: 120, default: 240 } },
  actions: {
    title: "Decision",
    actions: {
      name: (row) => row.name,
      words: (row) =>
        running() === row.id
          ? { state: "running", label: "Approving…" }
          : [
              { label: "Approve", icon: "check", onClick: () => setRunning(row.id) },
              { label: "Reject", icon: "x", danger: true, onClick: none },
            ],
    },
  },
};
const columns = third[kind] ? [...text, third[kind]] : text;
const chosen = rows.filter((row) => row.index % 3 === 0).map((row) => row.id);

render(
  () => (
    <Workspace>
      <Pane label="Orders">
        <Table
          label="Orders"
          rows={rows}
          rowKey={(row) => row.id}
          columns={columns}
          // all rows stand in the page up to 400, as in most lists; longer ones draw the rows in view
          virtual={count > 400 ? {} : undefined}
          open={(row) => ({ href: `#${row.id}` })}
          menu={kind === "menu" ? () => [{ label: "Rename", onClick: none }] : undefined}
          group={
            kind === "groups"
              ? (row) => ({ key: String(Math.floor(row.index / 10)), head: () => `Week ${Math.floor(row.index / 10)}` })
              : undefined
          }
          select={kind === "groups" ? { selected: chosen, onChange: none, all: "All orders", row: (row) => row.name } : undefined}
        />
      </Pane>
    </Workspace>
  ),
  root,
);
