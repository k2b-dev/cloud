import { createSignal, For } from "solid-js";
import { type ActionsColumn, type Column, ColumnMenu, createTableLayout, Pane, Table, type TableLayoutValue, Workspace } from "../src/v2";
import type { LayoutColumn } from "../src/v2/table-layout";

// One amount where a table has little room, "We receive" and "We pay" in its place where it has more
// (src/v2/table-below.browser.test.ts). All documents are invented.

export type BelowScene = "tables" | "personal" | "phone" | "fit" | "together";
export type BelowSnapshot = { scene: BelowScene; initial?: TableLayoutValue };

type Doc = { id: string; partner: string; kind: "in" | "out"; amount: string };
const documents = (count: number): Doc[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `INV-${100 + index}`,
    partner: ["Northwind Studio", "Blue Harbor Books", "Maple and Stone"][index % 3] ?? "",
    kind: index % 2 ? "out" : "in",
    amount: `${(index + 1) * 120} €`,
  }));

type Sort = Column<Doc>["sort"];
const amounts = (at: number, sort?: Sort): LayoutColumn<Doc>[] => [
  { id: "amount", title: "Amount", cell: (row) => row.amount, align: "end", width: { min: 80, default: 120 }, below: at, sort },
  {
    id: "receive",
    title: "We receive",
    cell: (row) => (row.kind === "in" ? row.amount : ""),
    align: "end",
    width: { min: 80, default: 120 },
    from: at,
    sort,
  },
  {
    id: "pay",
    title: "We pay",
    cell: (row) => (row.kind === "out" ? row.amount : ""),
    align: "end",
    width: { min: 80, default: 120 },
    from: at,
    sort,
  },
];
const partner: LayoutColumn<Doc> = {
  id: "partner",
  title: "Partner",
  cell: (row) => row.partner,
  width: { min: 120, default: 200 },
  rest: true,
};
const number: LayoutColumn<Doc> = { id: "number", title: "Number", cell: (row) => row.id, width: { min: 80, default: 110 } };
const columns = (at = 900, sort?: Sort) => [number, partner, ...amounts(at, sort)];

function Tables() {
  const [direction, setDirection] = createSignal<"ascending" | "descending">("ascending");
  const sort = {
    get direction() {
      return direction();
    },
    onSort: () => setDirection((now) => (now === "ascending" ? "descending" : "ascending")),
  };
  const rows = documents(3);
  return (
    <>
      <Table
        label="Grouped"
        columns={columns(900, sort)}
        rows={rows}
        rowKey={(row) => row.id}
        group={() => ({ key: "open", head: () => "Open" })}
        expand={{ content: (row) => row.partner, open: "INV-100" }}
      />
      <Table
        label="Tree"
        columns={columns()}
        rows={rows.slice(0, 1)}
        rowKey={(row) => row.id}
        tree={{
          branch: (row) => row.id === "INV-100",
          children: (row) => (row.id === "INV-100" ? rows.slice(1) : undefined),
          expanded: ["INV-100"],
          more: (row) => (row.id === "INV-100" ? true : undefined),
          loadMore: () => new Promise(() => {}),
        }}
      />
      <Table label="Long" columns={columns()} rows={documents(200)} rowKey={(row) => row.id} virtual={{}} />
      <Table label="Loading" columns={columns()} rows={[]} loading={{ rows: 2 }} />
      <Table
        label="Between"
        columns={[number, partner, { title: "Between", cell: () => "x", from: 700, below: 1000, width: { fixed: 90 } }]}
        rows={rows}
      />
      <Table
        label="Never"
        columns={[number, partner, { title: "Never", cell: () => "x", from: 900, below: 900, width: { fixed: 90 } }]}
        rows={rows}
      />
      <Table
        label="Dropped"
        columns={[number, partner, { title: "Short", cell: () => "x", drop: true, below: 900, width: { fixed: 90 } }]}
        rows={rows}
      />
    </>
  );
}

// Phone tables of 700 px: a column with `below` adds to that only in a pane where it shows.
const wide: LayoutColumn<Doc>[] = [
  { ...partner, width: { min: 120, default: 400 } },
  { ...number, width: { min: 80, default: 300 } },
];
function Fit() {
  return (
    <For each={[500, 750, 900]}>
      {(at) => (
        <Table
          label={`Below ${at}`}
          columns={[...wide, ...amounts(at).slice(0, 1)]}
          rows={documents(1)}
          rowKey={(row) => row.id}
          phone={(row) => ({ lines: [row.partner, row.amount] })}
        />
      )}
    </For>
  );
}
// the same with the pair in the place of the one amount
function Pair() {
  return (
    <Table
      label="Pair"
      columns={[...wide, ...amounts(500)]}
      rows={documents(1)}
      rowKey={(row) => row.id}
      phone={(row) => ({ lines: [row.partner, row.amount] })}
    />
  );
}

// Beside two texts in a cell and a column of actions, in a pane that scrolls its rows under the column headings.
const person: LayoutColumn<Doc> = { ...partner, cell: (row) => ({ lines: [row.partner, row.kind] }) };
const actions: ActionsColumn<Doc> = {
  title: "Actions",
  actions: {
    name: (row) => row.id,
    symbols: [() => ({ label: "Open", icon: "eye", onClick: () => {} }), () => ({ label: "Delete", icon: "trash", onClick: () => {} })],
  },
};
function Together() {
  return (
    <For each={[120, 400]}>
      {(px) => (
        <Table
          label={`Amount ${px}`}
          columns={[
            number,
            person,
            ...amounts(900).map((column, i) => (i ? column : { ...column, width: { min: 80, default: px } })),
            actions,
          ]}
          rows={documents(30)}
          rowKey={(row) => row.id}
        />
      )}
    </For>
  );
}

function Personal(props: { initial?: TableLayoutValue }) {
  const layout = createTableLayout<Doc>({
    key: "documents",
    initial: props.initial,
    columns: columns(),
  });
  return (
    <>
      <ColumnMenu layout={layout} />
      <Table label="Personal" columns={layout} rows={documents(3)} rowKey={(row) => row.id} />
    </>
  );
}

export function BelowFixture(props: BelowSnapshot) {
  return (
    <>
      <Workspace>
        <Pane label="Documents">
          <For each={[props.scene]}>
            {(scene) =>
              scene === "tables" ? (
                <Tables />
              ) : scene === "fit" ? (
                <>
                  <Fit />
                  <Pair />
                </>
              ) : scene === "together" ? (
                <Together />
              ) : scene === "personal" ? (
                <Personal initial={props.initial} />
              ) : (
                <Table
                  label="Phone"
                  columns={columns()}
                  rows={documents(3)}
                  rowKey={(row) => row.id}
                  phone={(row) => ({ lines: [row.partner, row.amount] })}
                />
              )
            }
          </For>
        </Pane>
      </Workspace>
      {/* a table that no pane holds, such as one in a plain dialog */}
      <div id="paneless">
        <Table label="Paneless" columns={columns()} rows={documents(1)} rowKey={(row) => row.id} />
      </div>
    </>
  );
}
