import { createSignal, type JSX, onMount } from "solid-js";
import {
  Bar,
  Button,
  Chip,
  type Column,
  ColumnMenu,
  createTableLayout,
  Dialog,
  Dot,
  Group,
  Icon,
  List,
  Pane,
  Row,
  Table,
  type TableGroup,
  type TableLayoutValue,
  Text,
  Workspace,
} from "../src/v2";

// Every form of the shared Table with the same made-up orders (src/v2/table-look.browser.test.ts): plain, with groups,
// as a window over many rows, with personal columns, with boxes, with a "…" and every kind of control in its cells, as a
// tree, inside a card, with rows that do nothing and as whole rows to choose. In each of them "b" is chosen and "d" is
// open where the form can. "amounts" holds money in two columns with sums in its group heads, "runs" many short groups
// that scroll with the page. "amounts-dialog" holds the money table in a dialog; "amounts-nested" holds it in a row's
// details, beside a list there and a popup in a cell.

export type TableLook =
  | "plain"
  | "groups"
  | "long"
  | "personal"
  | "select"
  | "controls"
  | "long-select"
  | "long-controls"
  | "tree"
  | "card"
  | "values"
  | "long-values"
  | "touch"
  | "frozen"
  | "amounts"
  | "runs"
  | "amounts-dialog"
  | "amounts-nested";

type Order = { id: string; name: string; customer: string; state: string; amount: string; late: boolean };
const orders: Order[] = [
  { id: "a", name: "Oak shelf", customer: "Northwind Studio", state: "Ready", amount: "240.00", late: false },
  { id: "b", name: "Walnut table", customer: "Blue Harbor Books", state: "In work", amount: "1,180.00", late: false },
  { id: "c", name: "Ash bench", customer: "Maple and Stone", state: "Ready", amount: "95.50", late: false },
  { id: "d", name: "Maple chair", customer: "Northwind Studio", state: "Late", amount: "310.00", late: true },
  { id: "e", name: "Pine door", customer: "Lakeside School", state: "Late", amount: "78.00", late: true },
  { id: "f", name: "Birch frame", customer: "Lakeside School", state: "Late", amount: "64.00", late: true },
];
const many: Order[] = Array.from({ length: 300 }, (_, index) => ({
  ...orders[index % orders.length]!,
  id: index < orders.length ? orders[index]!.id : `r${index}`,
  name: `${orders[index % orders.length]!.name} ${index + 1}`,
  late: index % 20 > 9,
}));

const key = (row: Order) => row.id;
const open = (row: Order) => ({ href: `#${row.id}` });
const phone = (row: Order) => ({ lines: [row.name, row.customer] as const, time: row.amount });
const group = (row: Order): TableGroup => ({ key: String(row.late), head: () => (row.late ? "Late" : "On time"), count: "3" });
// runs of ten rows, so many heads pass while a person scrolls
const run = (row: Order): TableGroup => {
  const at = Math.floor(many.indexOf(row) / 10);
  return { key: `run-${at}`, head: () => `Shelf ${at + 1}`, count: "10" };
};
const select = {
  selected: ["b"],
  onChange: () => undefined,
  all: "All orders",
  row: (row: Order) => row.name,
};

const columns: Column<Order>[] = [
  { title: "Order", cell: (row) => row.name, width: { min: 160, default: 260 }, rest: true },
  { title: "Customer", cell: (row) => row.customer, width: { min: 120, default: 200 } },
  {
    title: "State",
    cell: (row) => (
      <Text>
        <Dot status={row.late ? "warn" : "ok"} /> {row.state}
      </Text>
    ),
    width: { min: 100, default: 140 },
  },
  { title: "Amount", cell: (row) => row.amount, align: "end", width: { fixed: 120 } },
];
// two columns leave a narrow window; the table has no phone rows, so its group heads show the columns that stay
const leaving: Column<Order>[] = [
  { title: "Order", cell: (row) => row.name, width: { min: 120, default: 140 }, rest: true },
  { title: "Customer", cell: (row) => row.customer, width: { fixed: 200 }, from: 900 },
  { title: "State", cell: (row) => row.state, width: { fixed: 110 }, drop: true },
  { title: "Amount", cell: (row) => row.amount, align: "end", width: { fixed: 110 } },
];
const withControls: Column<Order>[] = [
  columns[0]!,
  { title: "Customer", cell: (row) => <Text href={`#customer-${row.id}`}>{row.customer}</Text>, width: { fixed: 200 } },
  { title: "Deed", cell: (row) => <Button aria-label={`Print ${row.name}`}>Print</Button>, width: { fixed: 110 } },
  {
    id: "note",
    title: "Note",
    cell: (row) => row.state,
    width: { fixed: 130 },
    editor: { input: "text", value: (row) => row.state, save: async () => undefined },
  },
  columns[3]!,
];

/** Money in (a badge elsewhere), money out (the quiet variant) and a plain number, in turn. */
const money = (row: Order) => {
  const at = orders.findIndex((order) => order.id === row.id) % 3;
  if (at === 0) return <Chip amount="in">+ 1,250.00 €</Chip>;
  if (at === 1)
    return (
      <Chip amount="out" variant="mark">
        − 532.30 €
      </Chip>
    );
  return "80.00 €";
};
const amounts: Column<Order>[] = [
  { title: "Order", cell: (row) => row.name, width: { min: 120, default: 200 }, rest: true },
  { title: "Balance", cell: money, align: "end", width: { fixed: 160 } },
  { title: "Customer", cell: (row) => row.customer, width: { fixed: 200 }, filter: "customer" },
  { title: "Amount", cell: money, align: "end", width: { fixed: 160 } },
];
const summed = (row: Order): TableGroup => ({ ...group(row), meta: "1,200.00 €" });

const flat = (label: string) => (
  <Table
    label={label}
    rows={orders.slice(0, 3)}
    rowKey={key}
    columns={amounts.map(({ filter, ...column }) => column)}
    phone={(row) => ({ lines: [row.name, row.customer], time: money(row) })}
  />
);
/** A popup that opens from a cell and a list inside a cell or a row's details keep the badge. */
const badge = () => <Chip amount="in">+ 9.00 €</Chip>;

/** Opens after mount, as a person's press would: the server renders no open dialog. */
const InDialog = () => {
  const [open, setOpen] = createSignal(false);
  onMount(() => setOpen(true));
  return (
    <Dialog open={open()} title="Order" wide onOpenChange={setOpen} foot={<Button>Close</Button>}>
      {flat("In a dialog")}
    </Dialog>
  );
};

const Personal = (props: { initial?: TableLayoutValue }) => {
  const layout = createTableLayout<Order>({
    initial: props.initial,
    columns: [
      { ...columns[0]!, id: "order", hideable: false },
      { ...columns[1]!, id: "customer", from: 820 },
      { ...columns[2]!, id: "state" },
      { ...columns[3]!, id: "amount" },
    ],
  });
  return (
    <Pane label="Orders" status={<Bar start="Orders" end={<ColumnMenu layout={layout} />} />}>
      <Table label="Orders" columns={layout} rows={orders} rowKey={key} open={open} current="d" group={group} phone={phone} />
    </Pane>
  );
};

type Folder = { id: string; name: string; size: string; children?: Folder[] };
const folders: Folder[] = [
  {
    id: "a",
    name: "Drawings",
    size: "3 files",
    children: [
      { id: "b", name: "Shelf.pdf", size: "1.2 MB" },
      { id: "d", name: "Table.pdf", size: "2.4 MB" },
    ],
  },
  { id: "c", name: "Invoices", size: "12 files", children: [] },
];

/** Boxes and groups, as a plain table or as a window over its rows. */
const Select = (props: { long?: boolean }) => (
  <Table
    label="Orders"
    rows={orders}
    rowKey={key}
    columns={columns}
    open={open}
    current="d"
    group={group}
    select={select}
    phone={phone}
    virtual={props.long ? {} : undefined}
  />
);

/** Boxes, a "…", symbols and every kind of control, as a plain table or as a window over its rows. */
const Controls = (props: { long?: boolean }) => (
  <Table
    label="Orders"
    rows={orders}
    rowKey={key}
    columns={withControls}
    open={open}
    current="d"
    select={select}
    rowAction={(row) => ({ icon: "printer", label: `Print ${row.name}`, onClick: () => undefined })}
    menu={() => [{ label: "Copy", onClick: () => undefined }]}
    phone={phone}
    virtual={props.long ? {} : undefined}
  />
);

const scenes: Record<Exclude<TableLook, "personal">, () => JSX.Element> = {
  amounts: () => (
    <Table
      label="Orders"
      rows={orders}
      rowKey={key}
      columns={amounts}
      open={open}
      current="d"
      group={summed}
      sort={{ column: 1, direction: "ascending" }}
      filters={() => (
        <button type="button" class="k2-th-filter" aria-label="Filter">
          <Icon name="filter" />
        </button>
      )}
      phone={(row) => ({ lines: [row.name, row.customer], time: money(row) })}
    />
  ),
  "amounts-dialog": () => <InDialog />,
  "amounts-nested": () => (
    <Table
      label="Orders"
      rows={orders.slice(0, 2)}
      rowKey={key}
      columns={[
        { title: "Order", cell: (row: Order) => row.name, rest: true },
        {
          title: "Popup",
          cell: () => (
            <div popover="auto" id="from-cell">
              {badge()}
            </div>
          ),
        },
        {
          title: "List",
          cell: () => (
            <List label="In a cell">
              <Row lines={["Deposit"]} end={badge()} />
            </List>
          ),
        },
      ]}
      expand={{
        open: "a",
        content: () => (
          <>
            {flat("In the details")}
            <List label="In the details, as a list">
              <Row lines={["Deposit"]} end={badge()} />
            </List>
          </>
        ),
      }}
      phone={(row) => ({ lines: [row.name, row.customer] })}
    />
  ),
  runs: () => <Table label="Orders" rows={many.slice(0, 60)} rowKey={key} columns={columns} group={run} phone={phone} />,
  plain: () => <Table label="Orders" rows={orders} rowKey={key} columns={columns} open={open} current="d" phone={phone} />,
  groups: () => (
    <Table
      label="Orders"
      rows={orders}
      rowKey={key}
      columns={leaving}
      open={open}
      current="d"
      group={group}
      menu={() => [{ label: "Copy", onClick: () => undefined }]}
    />
  ),
  long: () => (
    <Table label="Orders" rows={many} rowKey={key} columns={columns} open={open} current="d" group={run} virtual={{}} phone={phone} />
  ),
  select: () => <Select />,
  "long-select": () => <Select long />,
  controls: () => <Controls />,
  "long-controls": () => <Controls long />,
  tree: () => (
    <Table
      label="Files"
      rows={folders}
      rowKey={(row) => row.id}
      columns={[
        { title: "Name", cell: (row: Folder) => row.name, width: { min: 160, default: 260 }, rest: true },
        { title: "Size", cell: (row: Folder) => row.size, align: "end", width: { fixed: 120 } },
      ]}
      open={(row) => ({ href: `#${row.id}` })}
      current="d"
      tree={{ children: (row) => row.children, branch: (row) => row.children !== undefined }}
      phone={(row) => ({ lines: [row.name, row.size] })}
    />
  ),
  card: () => (
    <Group title="Delivery 12" count={3}>
      <Table
        label="Orders"
        rows={orders.slice(0, 3)}
        columns={[
          { title: "Order", cell: (row: Order) => row.name },
          { title: "Customer", cell: (row: Order) => row.customer },
          { title: "Amount", cell: (row: Order) => row.amount, align: "end" },
        ]}
      />
    </Group>
  ),
  values: () => <Table label="Orders" rows={orders} rowKey={key} columns={columns} phone={phone} />,
  "long-values": () => <Table label="Orders" rows={many} rowKey={key} columns={columns} phone={phone} virtual={{}} />,
  touch: () => (
    <Table label="Orders" rows={orders} rowKey={key} columns={columns} group={group} select={{ ...select, mode: "row" }} phone={phone} />
  ),
  frozen: () => (
    <Table
      label="Orders"
      rows={orders}
      rowKey={key}
      columns={columns.map((column) => ({ ...column, rest: undefined, width: { fixed: 420 } }))}
      open={open}
      current="d"
      group={group}
      select={select}
      sticky
      menu={() => [{ label: "Copy", onClick: () => undefined }]}
      phone={phone}
    />
  ),
};

export const TableLookFixture = (props: { look: TableLook; initial?: TableLayoutValue }) => (
  <Workspace>
    {props.look === "personal" ? <Personal initial={props.initial} /> : <Pane label="Orders">{scenes[props.look]()}</Pane>}
  </Workspace>
);
