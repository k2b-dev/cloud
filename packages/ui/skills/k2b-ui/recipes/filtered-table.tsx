// Recipe: a workshop's orders. In an application the service applies this declaration
// to the permitted orders and returns the rows, totals and lookup names for the address.
import { listenPopState, navigate } from "@k2b/ssr/nav";
import {
  Bar,
  Button,
  ColumnMenu,
  createCollectionSelection,
  createTableLayout,
  Dialog,
  Dot,
  Empty,
  Facts,
  FilterBar,
  Illustration,
  Input,
  ListOrder,
  Pane,
  Pending,
  SelectionBar,
  Table,
  type TableLayoutValue,
  Tabs,
  Text,
  tableOrder,
  Workspace,
} from "@k2b/ui/v2";
import { defineListQuery, field, type ListQueryStateOf, type LookupItem } from "@k2b/ui/v2/list-query";
import { batch, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";

const STATUS = [
  { value: "open", label: "Open" },
  { value: "work", label: "In progress" },
  { value: "done", label: "Done" },
] as const;

const customers = {
  "k-204": "Oswald family",
  "k-311": "Winter Architects",
  "k-118": "Meadowvale Utilities",
  "k-119": "Sample Square School",
  "k-120": "Exampleton Library",
  "k-121": "Paper Moon Studio",
  "k-122": "Sample family",
  "k-123": "Cloud Lake House",
};
const names: LookupItem[] = Object.entries(customers).map(([value, label]) => ({ value, label }));

export const orderQuery = defineListQuery({
  key: "orders",
  fields: {
    status: field.choice({ label: "Status", options: STATUS, common: true }),
    amount: field.numberRange({ label: "Amount", unit: "€", common: true, presets: [{ max: 500 }, { min: 500 }] }),
    customer: field.lookup({
      label: "Customer",
      common: true,
      load: async (query, { signal, limit }) => {
        signal.throwIfAborted();
        return { items: names.filter((item) => item.label.toLowerCase().includes(query.toLowerCase())).slice(0, limit) };
      },
      resolve: async (values) => names.filter((item) => values.includes(item.value)),
    }),
  },
  search: { label: "Order or customer" },
  sort: {
    options: {
      title: { label: "Order" },
      customer: { label: "Customer" },
      status: { label: "Status" },
      due: { label: "Due" },
      amount: { label: "Amount", directions: ["desc", "asc"] },
    },
    default: { field: "due", direction: "asc" },
  },
  group: { status: { label: "Status" }, customer: { label: "Customer" } },
});

type Order = {
  number: string;
  title: string;
  customer: keyof typeof customers;
  status: (typeof STATUS)[number]["value"];
  due: string;
  amount: number;
};

const order = (
  number: string,
  title: string,
  customer: Order["customer"],
  status: Order["status"],
  due: string,
  amount: number,
): Order => ({ number, title, customer, status, due, amount });
const orders = [
  order("A-1042", "Hallway cupboard", "k-204", "open", "2026-11-28", 1280),
  order("A-1047", "Oak kitchen fronts", "k-311", "work", "2026-12-02", 3420),
  order("A-1051", "Archive shelving", "k-118", "open", "2026-12-05", 760),
  order("A-1055", "Ash table top", "k-122", "work", "2026-12-08", 380),
  order("A-1059", "Coat rack", "k-119", "done", "2026-12-09", 1840),
  order("A-1063", "Bathroom cabinet", "k-123", "open", "2026-12-10", 460),
  order("A-1067", "Oak wall shelf", "k-121", "done", "2026-12-12", 348),
  order("A-1071", "Bench", "k-120", "work", "2026-12-13", 480),
  order("A-1075", "Drawers", "k-204", "done", "2026-12-14", 230),
  order("A-1079", "Book wall", "k-119", "done", "2026-12-15", 2670),
  order("A-1083", "Kitchen table", "k-311", "done", "2026-12-16", 860),
  order("A-1087", "Window sill", "k-123", "open", "2026-12-17", 320),
  order("A-1091", "Desk", "k-122", "done", "2026-12-18", 1140),
  order("A-1095", "Side table", "k-311", "open", "2026-12-19", 295),
  order("A-1099", "Replace doors", "k-118", "done", "2026-12-20", 1230),
  order("A-1103", "Bed frame", "k-204", "done", "2026-12-21", 1140),
  order("A-1107", "Lectern", "k-120", "work", "2026-12-22", 210),
  order("A-1111", "Picture frame", "k-121", "open", "2026-12-23", 140),
  order("A-1115", "Display case", "k-123", "done", "2026-12-24", 3100),
  order("A-1119", "Coat hooks", "k-122", "done", "2026-12-03", 95),
  order("A-1123", "Kitchen shelf", "k-122", "open", "2026-12-04", 180),
  order("A-1127", "Standing desk", "k-311", "done", "2026-12-06", 640),
  order("A-1131", "Refinish stairs", "k-120", "done", "2026-12-07", 2170),
  order("A-1135", "Corner bench", "k-123", "done", "2026-12-08", 1190),
  order("A-1139", "Partition", "k-119", "done", "2026-12-09", 1640),
  order("A-1143", "File shelving", "k-118", "done", "2026-12-10", 570),
  order("A-1147", "Entrance bench", "k-123", "done", "2026-12-11", 1670),
  order("A-1151", "Meeting table", "k-311", "done", "2026-12-12", 1900),
  order("A-1155", "Oak stool", "k-121", "open", "2026-12-13", 130),
  order("A-1159", "Tool crates", "k-118", "done", "2026-12-14", 220),
  order("A-1163", "Shoe rack", "k-204", "work", "2026-12-15", 270),
  order("A-1167", "Room divider", "k-120", "done", "2026-12-16", 875),
  order("A-1171", "Kitchen island", "k-122", "done", "2026-12-17", 5390),
  order("A-1175", "Door frame", "k-119", "open", "2026-12-18", 320),
];

// The example always opens in the week of 2 December 2026.
const thisWeek = (row: Order) => row.due >= "2026-11-30" && row.due < "2026-12-07";
const week = orders.filter(thisWeek);
const customer = (row: Order) => customers[row.customer];
const status = (row: Order) => STATUS.find((option) => option.value === row.status)!.label;
const badge = (row: Order) => (
  <Text>
    <Dot status={row.status === "work" ? "app" : "neutral"} /> {status(row)}
  </Text>
);
const due = (row: Order) => new Date(row.due).toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: "UTC" });
const euro = (amount: number) => `€${amount.toLocaleString("en-GB")}`;
const number = (row: Order) => row.number;
const address = (row: Order) => `#/orders/${row.number}`;
const filtered = "status=open,work&amount=500..";

type State = ListQueryStateOf<typeof orderQuery>;

export function readView(params: URLSearchParams) {
  let { view: _view, ...state } = orderQuery.parse(params).state;
  const selected = state.filters.customer;
  if (selected) {
    const known = selected.filter((id) => Object.hasOwn(customers, id));
    state = orderQuery.set(state, "customer", known) ?? orderQuery.clear(state, "customer");
  }
  const tab = params.get("tab");
  // The bare example starts filtered. An explicit tab also represents a list with all filters cleared.
  if (tab !== "all" && tab !== "week" && !orderQuery.serialize(state).size) state = orderQuery.parse(filtered).state;
  return { state, weekly: tab === "week" };
}

type Props = {
  address?: string;
  threeColumns?: boolean;
  loading?: boolean;
  pending?: boolean;
  initial?: ReturnType<typeof readView>;
  layout?: { key: string; initial?: TableLayoutValue };
};

export default function FilteredOrders(props: Props) {
  const [state, setState] = createSignal(props.initial?.state ?? orderQuery.parse(props.address ?? filtered).state);
  const [weekly, setWeekly] = createSignal(props.initial?.weekly ?? false);
  const change = (next: State, week = weekly()) => {
    if (week === weekly() && next === state()) return;
    const previous = state().search;
    batch(() => {
      setState(next);
      setWeekly(week);
      setHash("");
    });
    const params = orderQuery.serialize(next, location.search);
    params.set("tab", week ? "week" : "all");
    const replace = !!(previous && next.search && previous !== next.search);
    navigate(`?${params}`, { replace, scroll: "manual", viewTransition: false });
  };
  const sorting = tableOrder({
    query: orderQuery,
    state,
    href: (next) => {
      const params = orderQuery.serialize(next);
      params.set("tab", weekly() ? "week" : "all");
      return `?${params}`;
    },
    onChange: (next: State) => change(next),
  });
  const find = ({ filters, search }: State) => {
    const needle = search?.trim().toLowerCase();
    return orders.filter((row) => {
      if (needle && ![row.number, row.title, customer(row)].some((word) => word.toLowerCase().includes(needle))) return false;
      if (filters.status && !filters.status.includes(row.status)) return false;
      if (filters.customer && !filters.customer.includes(row.customer)) return false;
      return row.amount >= (filters.amount?.min ?? 0) && row.amount <= (filters.amount?.max ?? Infinity);
    });
  };
  const matches = createMemo(() => find(state()));
  const weekMatches = createMemo(() => matches().filter(thisWeek));
  const count = (hits: Order[], base: Order[]) =>
    props.loading ? undefined : hits.length === base.length ? hits.length : `${hits.length} of ${base.length}`;
  const rows = createMemo(() => {
    const { group, sort } = state();
    const value = (row: Order) => (sort.field === "customer" ? customer(row) : sort.field === "status" ? status(row) : row[sort.field]);
    const groupName = group === "customer" ? customer : status;
    return [...(weekly() ? weekMatches() : matches())].sort((a, b) => {
      const byGroup = group && groupName(a).localeCompare(groupName(b), "en");
      const x = value(a),
        y = value(b);
      const delta = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "en");
      return byGroup || (sort.direction === "asc" ? delta : -delta) || a.number.localeCompare(b.number, "en");
    });
  });
  const groups = createMemo(() => {
    const field = state().group;
    if (!field) return;
    const counts = Map.groupBy(rows(), (row) => row[field]);
    return (row: Order) => ({
      key: `${field}:${row[field]}`,
      head: () => (field === "customer" ? customer(row) : status(row)),
      count: String(counts.get(row[field])!.length),
    });
  });

  const layout = createTableLayout<Order>({
    key: props.threeColumns ? undefined : props.layout?.key,
    initial: props.threeColumns ? { hidden: ["customer", "status"], shown: ["due"] } : props.layout?.initial,
    columns: [
      {
        id: "title",
        title: "Order",
        cell: (row) => ({ lines: [row.title, row.number] }),
        sort: sorting.by("title"),
        rest: true,
        hideable: false,
        width: { min: 178, default: 286 },
      },
      { id: "customer", title: "Customer", cell: customer, sort: sorting.by("customer"), width: { min: 146, default: 200 } },
      { id: "status", title: "Status", cell: badge, sort: sorting.by("status"), width: { min: 118, default: 156 } },
      { id: "due", title: "Due", cell: due, sort: sorting.by("due"), from: 736, width: { min: 128, default: 148 } },
      {
        id: "amount",
        title: "Amount",
        cell: (row) => euro(row.amount),
        sort: sorting.by("amount"),
        align: "end",
        width: { min: 122, default: 144 },
      },
    ],
  });
  // The filter bar moves its controls into the sheet below 768 px. Between
  // 660 and 768 px the table still has column headings, so keep its menu available.
  const space = () => layout.space() ?? Infinity;
  const selection = createCollectionSelection({
    ids: () => rows().map(number),
    scope: () => ({ key: JSON.stringify([weekly(), state().filters, state().search]), total: rows().length }),
  });
  // Each tile sets the status filter, and takes it away while it is set. The counts leave this filter out, so the
  // tiles stay when one of them is pressed.
  const pending = () => {
    const anyStatus = orderQuery.clear(state(), "status");
    const waiting = find(anyStatus).filter((row) => !weekly() || thisWeek(row));
    return STATUS.flatMap(({ value }) => {
      if (value === "done") return [];
      const count = waiting.filter((row) => row.status === value).length;
      if (!count) return [];
      const current = state().filters.status?.join() === value;
      return [
        {
          mark: { icon: value === "open" ? "calendar-check" : "tool" },
          label: value === "open" ? "Confirm delivery dates" : "Check production",
          count,
          detail: value === "open" ? "Not started yet" : "In the workshop",
          current,
          onOpen: () => change(current ? anyStatus : (orderQuery.set(state(), "status", [value]) ?? state())),
        },
      ];
    });
  };
  const [summary, setSummary] = createSignal(false);
  const total = () => rows().reduce((sum, row) => sum + (selection.selected().has(row.number) ? row.amount : 0), 0);

  // The detail leaves the list mounted. Back also works after following a direct link.
  const [hash, setHash] = createSignal("");
  const detail = createMemo(() => orders.find((row) => address(row) === hash()));
  const restore = (url: URL) => {
    const next = readView(url.searchParams);
    batch(() => {
      setHash(url.hash);
      if (orderQuery.serialize(next.state).toString() !== orderQuery.serialize(state()).toString()) setState(next.state);
      setWeekly(next.weekly);
    });
  };
  onMount(() => {
    if (!props.initial && props.address === undefined && location.search) restore(new URL(location.href));
    else setHash(location.hash);
    onCleanup(listenPopState(({ url }) => restore(url)));
  });
  const back = () => {
    if (history.state?.fromOrders) return history.back();
    navigate("#/orders", { replace: true, scroll: "manual" });
    setHash("");
  };
  let input: HTMLInputElement | HTMLTextAreaElement | undefined;
  const search = (text: string) => {
    const next = orderQuery.set(state(), "q", text);
    if (next) change(next);
    else if (input) input.value = state().search ?? "";
  };
  // The words in the empty state leave with it, so the search takes the focus.
  const clearSearch = () => {
    search("");
    input?.focus();
  };

  return (
    <Workspace>
      <Pane.Split scrollKey="orders">
        <Pane
          label="Orders"
          head={
            <Bar
              start={
                <Tabs
                  label="Views"
                  items={[
                    {
                      label: "All orders",
                      count: weekly() ? undefined : count(matches(), orders),
                      current: !weekly(),
                      onClick: () => change(state(), false),
                    },
                    {
                      label: "This week",
                      count: weekly() ? count(weekMatches(), week) : undefined,
                      current: weekly(),
                      onClick: () => change(state(), true),
                    },
                  ]}
                />
              }
              end={
                <Show when={space() < 768}>
                  <ListOrder query={orderQuery} state={state()} history="manual" onChange={change} sort="icon" grouping={false} />
                  <Show when={space() >= 660}>
                    <ColumnMenu layout={layout} />
                  </Show>
                </Show>
              }
            />
          }
          above={<Pending label="Upcoming work" items={props.pending ? pending() : []} />}
          controls={
            <FilterBar
              statements="below"
              query={orderQuery}
              state={state()}
              history="manual"
              onChange={change}
              search={
                <Input
                  ref={input}
                  type="search"
                  icon="search"
                  label="Order or customer"
                  placeholder={space() < 660 ? "Search" : "Order or customer"}
                  value={state().search ?? ""}
                  onInput={search}
                  end={
                    <Show when={state().search}>
                      <Button variant="ghost" label="Clear search" icon="x" onClick={clearSearch} />
                    </Show>
                  }
                />
              }
              icons={{ status: "circle-dashed", amount: "currency-euro", customer: "user" }}
              names={{ customer: names }}
              sheetResults={`${rows().length} ${rows().length === 1 ? "order" : "orders"}`}
              resultsState={props.loading ? "loading" : undefined}
              quick={<ListOrder sort={false} history="manual" query={orderQuery} state={state()} onChange={change} />}
              end={<ColumnMenu layout={layout} />}
            />
          }
        >
          <Show
            when={rows().length}
            fallback={
              state().search ? (
                <Empty
                  fill
                  illustration={<Illustration name="search" />}
                  text={`No results for “${state().search}”. You can {action}.`}
                  inlineAction={{ label: "clear the search", onClick: clearSearch }}
                />
              ) : (
                <Empty
                  fill
                  illustration={<Illustration name="filter" />}
                  text="No orders match these filters. You can {action}."
                  inlineAction={{ label: "clear the filters", onClick: () => change({ ...state(), filters: orderQuery.reset().filters }) }}
                />
              )
            }
          >
            <Table
              label="Orders"
              scrollKey="orders-rows"
              rows={props.loading ? [] : rows()}
              rowKey={number}
              group={groups()}
              loading={props.loading && { rows: rows().length, lines: 2 }}
              current={detail()?.number}
              open={(row) => ({
                href: address(row),
                onNavigate: (event) => {
                  event.push(undefined, { scroll: "manual", state: { fromOrders: true } });
                  setHash(event.url.hash);
                },
              })}
              select={{
                selected: [...selection.selected()],
                onChange: selection.replace,
                all: "Select all orders",
                row: (row) => `Select ${row.title} ${row.number}`,
              }}
              phone={(row) => ({
                lines: [row.title, customer(row)],
                time: euro(row.amount),
                marks: `${status(row)} · ${due(row).slice(0, 6).trim()}`,
              })}
              columns={layout}
            />
          </Show>
          <SelectionBar
            count={selection.count()}
            actions={[{ icon: "sum", label: "Show total", onClick: () => setSummary(true) }]}
            onClear={selection.clear}
          />
          <Dialog open={summary()} title="Selection" onOpenChange={setSummary} status={`${selection.count()} selected`} foot={null}>
            <Facts items={[{ label: "Total", value: euro(total()) }]} />
          </Dialog>
        </Pane>
        <Show when={detail()}>
          {(row) => (
            <Pane
              detail
              label={row().title}
              back={{ label: "Orders", href: "#/orders", onNavigate: back }}
              head={
                <Bar
                  start={<Text type="lead">{row().title}</Text>}
                  end={<Button icon="x" variant="ghost" label="Close" closes href="#/orders" onNavigate={back} />}
                />
              }
            >
              <Facts
                items={[
                  { label: "Number", value: row().number },
                  { label: "Customer", value: customer(row()) },
                  { label: "Status", value: badge(row()) },
                  { label: "Due", value: due(row()) },
                  { label: "Amount", value: euro(row().amount) },
                ]}
              />
            </Pane>
          )}
        </Show>
      </Pane.Split>
    </Workspace>
  );
}

export const states = {
  threeColumns: () => <FilteredOrders threeColumns address={`${filtered}&sort=due.desc`} />,
  unfiltered: () => <FilteredOrders address="" />,
  grouped: () => <FilteredOrders address="group=status" />,
  pending: () => <FilteredOrders pending />,
  empty: () => <FilteredOrders address="q=Steel" />,
  loading: () => <FilteredOrders loading />,
  editor: { render: () => <FilteredOrders address="status=open,work" />, press: "Edit filter Status is Open or In progress" },
};
