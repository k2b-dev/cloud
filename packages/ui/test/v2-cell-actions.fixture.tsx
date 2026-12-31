import { createSignal, type JSX } from "solid-js";
import { isServer } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import {
  Bar,
  type CellStatus,
  type Column,
  ColumnMenu,
  createTableLayout,
  Pane,
  Table,
  type TableColumn,
  type TableLayoutValue,
  Workspace,
} from "../src/v2";

// Actions in the cells of the shared Table with made-up orders (src/v2/cell-actions.browser.test.ts and
// src/v2/cell-action-presses.browser.test.ts). A press runs at once, answers after `delay` and leaves a line in
// `window.__cells.log`, so a test counts what really ran.

export type CellsScene = "work" | "states" | "tree" | "personal" | "loading" | "empty" | "plain-menu" | "long" | "heights";
export type CellsLook = {
  scene: CellsScene;
  /** How long an approval runs in ms; -1 answers inside the click. */
  delay?: number;
  /** What an answer leads to: a result with undo, a failure, a row that leaves, or one that moves to the end. */
  answer?: "done" | "failed" | "gone" | "last";
  /** The app shows the running state only after so many ms. */
  late?: number;
  locale?: "en" | "de";
  /** Height of the rows: 40 px with one line, 44 with a mark, 52 with two lines. */
  row?: 40 | 44 | 52;
  /** The two lines of a row of 52 px may stand beside each other where there is room; its rows are 40 px then. */
  beside?: boolean;
  count?: number;
  /** The app builds its columns anew with every state. */
  rebuilt?: boolean;
  /** The columns of text have fixed widths; `last` puts the symbols before them and leaves the words out. */
  fixed?: "first" | "last";
  /** Without a column of actions, to compare the speed. */
  bare?: boolean;
  initial?: TableLayoutValue;
};

export type CellsWindow = {
  look: CellsLook;
  log: string[];
  /** New objects for the same rows, as after a refetch. */
  refresh: () => void;
  /** Takes a row away, as somebody else's work does. */
  remove: (id: string) => void;
};

type Order = { id: string; name: string; customer: string };
const names = ["Oak shelf", "Walnut table", "Ash bench", "Maple chair", "Pine door", "Birch frame", "Cedar box", "Elm desk"];
const customers = ["Northwind Studio", "Blue Harbor Books", "Maple and Stone", "Lakeside School"];
const orders = (count: number): Order[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `o${index + 1}`,
    name: index < names.length ? names[index]! : `${names[index % names.length]} ${index + 1}`,
    customer: customers[index % customers.length]!,
  }));

const none = () => undefined;
const states: Record<string, CellStatus | undefined> = {
  o2: { state: "running", label: "Approving…" },
  o3: { state: "done", label: "Approved, 14:20", undo: none },
  o4: { state: "failed", label: "Not approved", reason: "The order has no address", retry: none },
  o5: { state: "blocked", reason: "Already shipped" },
  o6: { state: "done", label: "Approved, 14:20" },
};

export const CellsFixture = (props: CellsLook) => {
  const [rows, setRows] = createSignal(orders(props.count ?? 8));
  const [status, setStatus] = createSignal<Readonly<Record<string, CellStatus | undefined>>>(props.scene === "states" ? states : {});
  const [kept, setKept] = createSignal<ReadonlySet<string>>(new Set(props.scene === "states" ? ["o2"] : []));
  const log = (line: string) => window.__cells.log.push(line);
  const put = (id: string, next: CellStatus | undefined) => setStatus((all) => ({ ...all, [id]: next }));
  const remove = (id: string) => setRows((all) => all.filter((row) => row.id !== id));

  const answer = (id: string) => {
    if (props.answer === "gone") return remove(id);
    if (props.answer === "last") {
      put(id, undefined);
      return setRows((all) => [...all.filter((row) => row.id !== id), ...all.filter((row) => row.id === id)]);
    }
    if (props.answer === "failed")
      return put(id, {
        state: "failed",
        label: "Not approved",
        reason: "The order has no address",
        retry: () => {
          log(`retry ${id}`);
          put(id, { state: "running", label: "Approving…" });
          setTimeout(() => put(id, { state: "done", label: "Approved, 14:20" }), 300);
        },
      });
    put(id, {
      state: "done",
      label: "Approved, 14:20",
      undo: () => {
        log(`undo ${id}`);
        put(id, undefined);
      },
    });
  };
  const approve = (id: string) => {
    log(`approve ${id}`);
    const delay = props.delay ?? 300;
    if (delay < 0) return answer(id);
    const run = () => {
      put(id, { state: "running", label: "Approving…" });
      setTimeout(() => answer(id), delay);
    };
    if (props.late) setTimeout(run, props.late);
    else run();
  };

  if (!isServer) Object.assign(window.__cells, { refresh: () => setRows((all) => all.map((row) => ({ ...row }))), remove });

  const text: Column<Order>[] = [
    {
      title: "Order",
      cell: (row) => (props.row === 52 ? { lines: [row.name, row.id] } : row.name),
      ...(props.row === 44 ? { mark: (row: Order) => ({ icon: "package" }) } : {}),
      width: { min: 140, default: 240 },
      rest: true,
    },
    // text that wraps keeps two lines under each other
    {
      title: "Customer",
      cell: (row) => row.customer,
      width: { min: 120, default: 180 },
      ...(props.row === 52 && !props.beside ? { wrap: true } : {}),
    },
  ];
  const decision: TableColumn<Order> = {
    title: "Decision",
    width: { min: 200, default: 260 },
    actions: {
      name: (row) => row.name,
      words: (row) =>
        status()[row.id] ?? [
          { label: "Approve", icon: "check", onClick: () => approve(row.id) },
          { label: "Reject", icon: "x", danger: true, onClick: () => log(`reject ${row.id}`) },
        ],
    },
  };
  const one: TableColumn<Order> = {
    title: "Hand over",
    width: { fixed: 160 },
    actions: { name: (row) => row.name, words: (row) => [{ label: "Hand over", icon: "send", onClick: () => log(`hand over ${row.id}`) }] },
  };
  const tools: TableColumn<Order> = {
    title: "Tools",
    actions: {
      name: (row) => row.name,
      symbols: [
        (row) => ({
          label: "Bookmark",
          icon: "bookmark",
          pressed: kept().has(row.id),
          onClick: () => {
            log(`bookmark ${row.id}`);
            setKept((all) => new Set(all.has(row.id) ? [...all].filter((id) => id !== row.id) : [...all, row.id]));
          },
        }),
        (row) =>
          row.id === "o3"
            ? { label: "Print", icon: "printer", blocked: "There is no label yet", onClick: () => log(`print ${row.id}`) }
            : { label: "Print", icon: "printer", href: `#print-${row.id}` },
        (row) =>
          row.id === "o4"
            ? undefined
            : ((props.scene === "states" && row.id !== "o5" ? status()[row.id] : undefined) ?? {
                label: "Delete",
                icon: "trash",
                danger: true,
                onClick: () => log(`delete ${row.id}`),
              }),
      ],
    },
  };
  const open = (row: Order) => ({ onOpen: () => log(`open ${row.id}`) });
  const menu = (row: Order) => (row.id === "o6" ? [] : [{ label: "Copy", onClick: () => log(`copy ${row.id}`) }]);
  const phone = (row: Order) => ({ lines: [row.name, row.customer] as const });
  const plain: TableColumn<Order>[] = [
    { title: "Order", cell: (row) => row.name, width: { fixed: 240 } },
    { title: "Customer", cell: (row) => row.customer, width: { fixed: 180 } },
  ];
  const all: readonly TableColumn<Order>[] = props.bare
    ? text
    : props.fixed === "last"
      ? [tools, ...plain]
      : props.fixed
        ? [...plain, decision, tools]
        : [...text, decision, one, tools];

  const Personal = () => {
    const layout = createTableLayout<Order>({
      initial: props.initial,
      columns: [
        { ...text[0]!, id: "order" },
        { ...text[1]!, id: "customer", from: 700 },
        { ...decision, id: "decision" },
        { ...tools, id: "tools" },
      ],
    });
    return (
      <Pane label="Orders" status={<Bar start="Orders" end={<ColumnMenu layout={layout} />} />}>
        <Table label="Orders" rows={rows()} rowKey={(row) => row.id} columns={layout} open={open} menu={menu} phone={phone} />
      </Pane>
    );
  };
  const table = (extra: { current?: string; loading?: boolean; none?: boolean } = {}) => (
    <Table
      label="Orders"
      rows={extra.none ? [] : rows()}
      rowKey={(row) => row.id}
      columns={props.rebuilt && status() ? all.map((column) => ({ ...column })) : all}
      open={open}
      menu={menu}
      phone={phone}
      current={extra.current}
      loading={extra.loading}
      empty={{ text: "No orders yet." }}
    />
  );
  const scenes: Record<Exclude<CellsScene, "personal">, () => JSX.Element> = {
    work: () => table(),
    heights: () => table(),
    states: () => (
      <Table
        label="Orders"
        rows={rows()}
        rowKey={(row) => row.id}
        columns={all}
        open={open}
        menu={menu}
        phone={phone}
        current="o8"
        select={{ selected: ["o7"], onChange: none, all: "All orders", row: (row) => row.name }}
      />
    ),
    loading: () => table({ loading: true, none: true }),
    empty: () => table({ none: true }),
    "plain-menu": () => (
      <Table label="Orders" rows={rows()} rowKey={(row) => row.id} columns={all} open={open} menu={() => []} phone={phone} />
    ),
    long: () => (
      <Table
        label="Orders"
        rows={rows()}
        rowKey={(row) => row.id}
        columns={props.bare ? text : [...text, decision]}
        open={open}
        phone={phone}
        virtual={{}}
      />
    ),
    tree: () => (
      <Table
        label="Orders"
        rows={rows().slice(0, 2)}
        rowKey={(row) => row.id}
        columns={all}
        open={open}
        menu={menu}
        phone={phone}
        current="o3"
        tree={{
          branch: (row) => row.id === "o1",
          children: (row) => (row.id === "o1" ? rows().slice(2, 5) : undefined),
        }}
      />
    ),
  };
  return (
    <LocaleProvider locale={props.locale ?? "en"}>
      <Workspace>{props.scene === "personal" ? <Personal /> : <Pane label="Orders">{scenes[props.scene]()}</Pane>}</Workspace>
    </LocaleProvider>
  );
};
