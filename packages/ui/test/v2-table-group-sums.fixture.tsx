import { createSignal, onMount } from "solid-js";
import {
  type ActionsColumn,
  ColumnMenu,
  createTableLayout,
  Pane,
  Table,
  type TableGroup,
  type TableLayoutValue,
  Text,
  Workspace,
} from "../src/v2";
import type { LayoutColumn } from "../src/v2/table-layout";

// Sums of a group below the columns they belong to (src/v2/table-group-sums.browser.test.ts). All documents are invented.

export type SumsOptions = {
  /** Columns without a width share the room, with widths that are no whole pixels. */
  shares?: boolean;
  personal?: boolean;
  initial?: TableLayoutValue;
  select?: boolean;
  sticky?: boolean;
  /** A "…" and a shortcut at the end of each row. */
  ends?: boolean;
  /** A column of symbols after the amounts. */
  actions?: boolean;
  /** Signs and editors in the cells with amounts. */
  cells?: boolean;
  virtual?: boolean;
  phone?: boolean;
  /** A document for each place, "in" or "out"; three groups of three without it. */
  rows?: number;
  headings?: boolean;
  /** The one text at the end, beside the sums. */
  meta?: boolean;
  linked?: boolean;
  /** The name of a group is an element, not plain text. */
  element?: boolean;
  /** The columns from the start, in this order, in place of all. */
  order?: readonly string[];
  /** The columns with a sum, in place of the amounts. */
  sums?: readonly string[];
  /** No column leaves, so a narrow pane scrolls sideways over all sums. */
  every?: boolean;
  /** A column of actions opens the row. */
  first?: boolean;
  drop?: boolean;
};
export type SumsControls = { order: (ids: readonly string[]) => void; load: (on: boolean) => void; refresh: () => void };
declare global {
  interface Window {
    __sums?: SumsControls;
  }
}

type Doc = { id: string; partner: string; due: string; group: number; amount: number };
const PARTNERS = ["Northwind Studio", "Blue Harbor Books", "Maple and Stone"];
const documents = (count: number): Doc[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `INV-${100 + index}`,
    partner: PARTNERS[index % 3] ?? "",
    due: `${(index % 28) + 1} March`,
    group: Math.floor(index / 3),
    amount: (index % 2 ? -1 : 1) * (index + 1) * 118.5,
  }));
const euro = (amount: number) =>
  `${amount < 0 ? "−" : ""}${Math.abs(amount).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

const NAMES = [
  "Overdue",
  "Due this week, with every partner who asked for more time in writing and has not sent an answer since then",
  "Later",
];

export function SumsFixture(props: SumsOptions) {
  const [rows, setRows] = createSignal(documents(props.rows ?? 9));
  const [loading, setLoading] = createSignal(false);
  const [selected, setSelected] = createSignal<readonly string[]>([]);
  const width = (min: number, px: number) => (props.shares ? undefined : { min, default: px });
  const amount = (id: string, title: string, cell: (row: Doc) => string, range: { from?: number; below?: number }): LayoutColumn<Doc> => ({
    id,
    title,
    align: "end",
    width: width(80, 130),
    ...(props.every ? {} : range),
    ...(props.cells ? { icon: (row: Doc) => (cell(row) ? "arrow-up" : undefined) } : {}),
    cell,
  });
  const known: LayoutColumn<Doc>[] = [
    { id: "number", title: "Number", cell: (row) => row.id, width: width(80, 110) },
    { id: "partner", title: "Partner", cell: (row) => row.partner, width: width(120, 220), rest: true },
    {
      id: "due",
      title: "Due",
      cell: (row) => row.due,
      width: width(70, 100),
      ...(props.drop ? { drop: true } : props.every ? {} : { from: 700 }),
    },
    amount("amount", "Amount", (row) => euro(row.amount), { below: 900 }),
    amount("receive", "We receive", (row) => (row.amount > 0 ? euro(row.amount) : ""), { from: 900 }),
    amount("pay", "We pay", (row) => (row.amount < 0 ? euro(-row.amount) : ""), { from: 900 }),
    props.cells
      ? {
          id: "tax",
          title: "Tax",
          align: "end",
          width: width(80, 130),
          cell: (row) => euro(row.amount / 10),
          editor: { input: "number", value: (row: Doc) => row.amount / 10, save: async () => {} },
        }
      : amount("tax", "Tax", (row) => euro(row.amount / 10), {}),
  ];
  const all = props.order?.flatMap((id) => known.filter((column) => column.id === id)) ?? known;
  const tools: ActionsColumn<Doc> = {
    title: "Tools",
    actions: {
      name: (row) => row.id,
      symbols: [() => ({ label: "Open", icon: "eye", onClick: () => {} }), () => ({ label: "Send", icon: "mail", onClick: () => {} })],
    },
  };
  const [order, setOrder] = createSignal<readonly string[]>(all.map(({ id }) => id));
  const shown = () => order().flatMap((id) => known.filter((column) => column.id === id));
  const columns = () => [...(props.first ? [tools] : []), ...shown(), ...(props.actions ? [tools] : [])];
  const layout = props.personal ? createTableLayout<Doc>({ key: "documents", initial: props.initial, columns: all }) : undefined;
  const group = (row: Doc): TableGroup => {
    const of = rows().filter((other) => other.group === row.group);
    const total = (sign: 1 | -1) => of.reduce((sum, { amount }) => (Math.sign(amount) === sign ? sum + Math.abs(amount) : sum), 0);
    const name = NAMES[row.group % 3] ?? "";
    return {
      key: String(row.group),
      head: () => (props.linked ? <a href={`#group-${row.group}`}>{name}</a> : props.element ? <Text>{name}</Text> : name),
      count: String(of.length),
      meta: props.meta === false ? undefined : `${euro(total(1) - total(-1))} together`,
      action: row.group % 3 === 1 ? undefined : { label: "Remind all", onClick: () => {} },
      // the third group gives a sum for one of the two directions alone
      sums: props.sums
        ? Object.fromEntries(props.sums.map((id) => [id, euro(total(1) + total(-1))]))
        : {
            amount: euro(total(1) - total(-1)),
            receive: euro(total(1)),
            ...(row.group % 3 === 2 ? {} : { pay: () => <Text>{euro(total(-1))}</Text> }),
          },
    };
  };
  onMount(() => {
    window.__sums = { order: setOrder, load: setLoading, refresh: () => setRows((now) => now.map((row) => ({ ...row }))) };
  });
  return (
    <Workspace>
      <Pane label="Documents" status={layout ? <ColumnMenu layout={layout} /> : undefined}>
        <Table<Doc>
          label="Documents"
          columns={layout ?? columns()}
          rows={rows()}
          rowKey={(row) => row.id}
          group={group}
          groupsFold={!props.headings}
          loading={loading()}
          sticky={props.sticky}
          virtual={props.virtual ? {} : undefined}
          select={
            props.select
              ? { selected: selected(), onChange: setSelected, all: "All documents", row: (row) => `Select ${row.id}` }
              : undefined
          }
          menu={props.ends ? () => [{ label: "Rename", onClick: () => {} }] : undefined}
          rowAction={props.ends ? () => ({ label: "Preview", icon: "eye", onClick: () => {} }) : undefined}
          phone={props.phone ? (row) => ({ lines: [row.partner, row.id], time: euro(row.amount) }) : undefined}
        />
      </Pane>
    </Workspace>
  );
}
