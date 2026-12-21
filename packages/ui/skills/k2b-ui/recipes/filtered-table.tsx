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
  { value: "open", label: "Offen" },
  { value: "work", label: "In Arbeit" },
  { value: "done", label: "Erledigt" },
] as const;

const customers = {
  "k-204": "Familie Oswald",
  "k-311": "Architekturbüro Winter",
  "k-118": "Stadtwerke Auental",
  "k-119": "Schule am Musterplatz",
  "k-120": "Bücherei Beispielau",
  "k-121": "Atelier Papiermond",
  "k-122": "Familie Muster",
  "k-123": "Haus am Wolkensee",
};
const names: LookupItem[] = Object.entries(customers).map(([value, label]) => ({ value, label }));

export const orderQuery = defineListQuery({
  key: "orders",
  fields: {
    status: field.choice({ label: "Status", options: STATUS, common: true }),
    amount: field.numberRange({ label: "Betrag", unit: "€", common: true, presets: [{ max: 500 }, { min: 500 }] }),
    customer: field.lookup({
      label: "Kunde",
      common: true,
      load: async (query, { signal, limit }) => {
        signal.throwIfAborted();
        return { items: names.filter((item) => item.label.toLowerCase().includes(query.toLowerCase())).slice(0, limit) };
      },
      resolve: async (values) => names.filter((item) => values.includes(item.value)),
    }),
  },
  search: { label: "Auftrag oder Kunde" },
  sort: {
    options: {
      title: { label: "Auftrag" },
      customer: { label: "Kunde" },
      status: { label: "Status" },
      due: { label: "Fällig" },
      amount: { label: "Betrag", directions: ["desc", "asc"] },
    },
    default: { field: "due", direction: "asc" },
  },
  group: { status: { label: "Status" }, customer: { label: "Kunde" } },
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
  order("A-1042", "Einbauschrank Flur", "k-204", "open", "2026-11-28", 1280),
  order("A-1047", "Küchenfront Eiche", "k-311", "work", "2026-12-02", 3420),
  order("A-1051", "Regal Archiv", "k-118", "open", "2026-12-05", 760),
  order("A-1055", "Tischplatte Esche", "k-122", "work", "2026-12-08", 380),
  order("A-1059", "Garderobe", "k-119", "done", "2026-12-09", 1840),
  order("A-1063", "Badschrank", "k-123", "open", "2026-12-10", 460),
  order("A-1067", "Wandregal Eiche", "k-121", "done", "2026-12-12", 348),
  order("A-1071", "Sitzbank", "k-120", "work", "2026-12-13", 480),
  order("A-1075", "Schubladen", "k-204", "done", "2026-12-14", 230),
  order("A-1079", "Bücherwand", "k-119", "done", "2026-12-15", 2670),
  order("A-1083", "Küchentisch", "k-311", "done", "2026-12-16", 860),
  order("A-1087", "Fensterbank", "k-123", "open", "2026-12-17", 320),
  order("A-1091", "Schreibtisch", "k-122", "done", "2026-12-18", 1140),
  order("A-1095", "Beistelltisch", "k-311", "open", "2026-12-19", 295),
  order("A-1099", "Türen erneuern", "k-118", "done", "2026-12-20", 1230),
  order("A-1103", "Bettgestell", "k-204", "done", "2026-12-21", 1140),
  order("A-1107", "Lesepult", "k-120", "work", "2026-12-22", 210),
  order("A-1111", "Bilderrahmen", "k-121", "open", "2026-12-23", 140),
  order("A-1115", "Vitrine", "k-123", "done", "2026-12-24", 3100),
  order("A-1119", "Kleiderhaken", "k-122", "done", "2026-12-03", 95),
  order("A-1123", "Küchenregal", "k-122", "open", "2026-12-04", 180),
  order("A-1127", "Stehpult", "k-311", "done", "2026-12-06", 640),
  order("A-1131", "Treppe aufarbeiten", "k-120", "done", "2026-12-07", 2170),
  order("A-1135", "Eckbank", "k-123", "done", "2026-12-08", 1190),
  order("A-1139", "Trennwand", "k-119", "done", "2026-12-09", 1640),
  order("A-1143", "Regal für Akten", "k-118", "done", "2026-12-10", 570),
  order("A-1147", "Bank am Eingang", "k-123", "done", "2026-12-11", 1670),
  order("A-1151", "Konferenztisch", "k-311", "done", "2026-12-12", 1900),
  order("A-1155", "Hocker Eiche", "k-121", "open", "2026-12-13", 130),
  order("A-1159", "Kisten für Werkzeuge", "k-118", "done", "2026-12-14", 220),
  order("A-1163", "Schuhregal", "k-204", "work", "2026-12-15", 270),
  order("A-1167", "Raumteiler", "k-120", "done", "2026-12-16", 875),
  order("A-1171", "Kücheninsel", "k-122", "done", "2026-12-17", 5390),
  order("A-1175", "Türrahmen", "k-119", "open", "2026-12-18", 320),
];

// The example always opens in the week of 2 December 2026.
const thisWeek = (row: Order) => row.due >= "2026-11-30" && row.due < "2026-12-07";
const week = orders.filter(thisWeek);
const customer = (row: Order) => customers[row.customer];
const status = (row: Order) => STATUS.find((option) => option.value === row.status)!.label;
const badge = (row: Order) => (
  <Text>
    <Dot status={row.status === "open" ? "warn" : row.status === "done" ? "new" : "app"} /> {status(row)}
  </Text>
);
const due = (row: Order) => row.due.split("-").reverse().join(".");
const euro = (amount: number) => `${amount.toLocaleString("de-DE")} €`;
const number = (row: Order) => row.number;
const address = (row: Order) => `#/auftraege/${row.number}`;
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
    });
    if (!props.initial) return;
    const params = orderQuery.serialize(next, location.search);
    params.set("tab", week ? "week" : "all");
    const replace = !!(previous && next.search && previous !== next.search);
    navigate(`?${params}`, { replace, scroll: "manual", viewTransition: false });
  };
  const sorting = tableOrder({ query: orderQuery, state, onChange: change });
  const matches = createMemo(() => {
    const { filters, search } = state();
    const needle = search?.trim().toLowerCase();
    return orders.filter((row) => {
      if (needle && ![row.number, row.title, customer(row)].some((word) => word.toLowerCase().includes(needle))) return false;
      if (filters.status && !filters.status.includes(row.status)) return false;
      if (filters.customer && !filters.customer.includes(row.customer)) return false;
      return row.amount >= (filters.amount?.min ?? 0) && row.amount <= (filters.amount?.max ?? Infinity);
    });
  });
  const weekMatches = createMemo(() => matches().filter(thisWeek));
  const count = (hits: Order[], base: Order[]) =>
    props.loading ? undefined : hits.length === base.length ? hits.length : `${hits.length} von ${base.length}`;
  const rows = createMemo(() => {
    const { group, sort } = state();
    const value = (row: Order) => (sort.field === "customer" ? customer(row) : sort.field === "status" ? status(row) : row[sort.field]);
    const groupName = group === "customer" ? customer : status;
    return [...(weekly() ? weekMatches() : matches())].sort((a, b) => {
      const byGroup = group && groupName(a).localeCompare(groupName(b), "de");
      const x = value(a),
        y = value(b);
      const delta = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "de");
      return byGroup || (sort.direction === "asc" ? delta : -delta) || a.number.localeCompare(b.number, "de");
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
        title: "Auftrag",
        cell: (row) => ({ lines: [row.title, row.number] }),
        sort: sorting.by("title"),
        rest: true,
        hideable: false,
        width: { min: 178, default: 286 },
      },
      { id: "customer", title: "Kunde", cell: customer, sort: sorting.by("customer"), width: { min: 146, default: 200 } },
      { id: "status", title: "Status", cell: badge, sort: sorting.by("status"), width: { min: 118, default: 156 } },
      { id: "due", title: "Fällig", cell: due, sort: sorting.by("due"), from: 736, width: { min: 128, default: 148 } },
      {
        id: "amount",
        title: "Betrag",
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
  const pending = () =>
    STATUS.flatMap(({ value }) => {
      if (value === "done") return [];
      const count = rows().filter((row) => row.status === value).length;
      if (!count) return [];
      return [
        {
          label: value === "open" ? "Liefertermine bestätigen" : "Fertigung prüfen",
          count,
          onOpen: () => change(orderQuery.set(state(), "status", [value]) ?? state()),
        },
      ];
    });
  const [summary, setSummary] = createSignal(false);
  const total = () => rows().reduce((sum, row) => sum + (selection.selected().has(row.number) ? row.amount : 0), 0);

  // The dialog leaves the list mounted. Back also works after following a direct link.
  const [hash, setHash] = createSignal("");
  const detail = createMemo(() => orders.find((row) => address(row) === hash()));
  onMount(() => {
    setHash(location.hash);
    onCleanup(
      listenPopState(({ url }) => {
        setHash(url.hash);
        if (!props.initial) return;
        const next = readView(url.searchParams);
        if (orderQuery.serialize(next.state).toString() !== orderQuery.serialize(state()).toString()) setState(next.state);
        setWeekly(next.weekly);
      }),
    );
  });
  const back = () => {
    if (history.state?.fromOrders) return history.back();
    navigate("#", { replace: true, scroll: "manual" });
    setHash("");
  };
  let input: HTMLInputElement | HTMLTextAreaElement | undefined;
  const search = (text: string) => {
    const next = orderQuery.set(state(), "q", text);
    if (next) change(next);
    else if (input) input.value = state().search ?? "";
  };
  const reset = () => {
    change({ filters: {}, sort: state().sort, group: state().group });
    input?.focus();
  };

  return (
    <Workspace>
      <Pane
        label="Aufträge"
        head={
          <Bar
            start={
              <Tabs
                label="Ansichten"
                items={[
                  { label: "Alle Aufträge", count: count(matches(), orders), current: !weekly(), onClick: () => change(state(), false) },
                  { label: "Diese Woche", count: count(weekMatches(), week), current: weekly(), onClick: () => change(state(), true) },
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
        status={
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
                label="Auftrag oder Kunde"
                placeholder={space() < 660 ? "Suchen" : "Auftrag oder Kunde"}
                value={state().search ?? ""}
                onInput={search}
                end={
                  <Show when={state().search}>
                    <Button
                      variant="ghost"
                      label="Suche leeren"
                      icon="x"
                      onClick={() => {
                        search("");
                        input?.focus();
                      }}
                    />
                  </Show>
                }
              />
            }
            icons={{ status: "circle-dashed", amount: "currency-euro", customer: "user" }}
            names={{ customer: names }}
            sheetResults={`${rows().length} ${rows().length === 1 ? "Auftrag" : "Aufträge"}`}
            resultsState={props.loading ? "loading" : undefined}
            quick={<ListOrder sort={false} history="manual" query={orderQuery} state={state()} onChange={change} />}
            end={<ColumnMenu layout={layout} />}
          />
        }
      >
        <Pending title="Anstehend" items={props.pending ? pending() : []} />
        <Show
          when={props.loading || rows().length}
          fallback={
            <Empty
              illustration={<Illustration name="search" />}
              title="Keine passenden Aufträge"
              text="Ändere die Suche oder {action}."
              inlineAction={{ label: "setz Suche und Filter zurück", onClick: reset }}
            />
          }
        >
          <Table
            label="Aufträge"
            rows={props.loading ? [] : rows()}
            rowKey={number}
            group={groups()}
            loading={props.loading && { rows: 3, lines: 2 }}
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
              all: "Alle Aufträge auswählen",
              row: (row) => `${row.title} ${row.number} auswählen`,
            }}
            phone={(row) => ({
              lines: [row.title, customer(row)],
              time: euro(row.amount),
              marks: `${status(row)} · ${due(row).slice(0, 6)}`,
            })}
            columns={layout}
          />
        </Show>
        <SelectionBar
          count={selection.count()}
          actions={[{ icon: "sum", label: "Summe anzeigen", onClick: () => setSummary(true) }]}
          onClear={selection.clear}
        />
      </Pane>
      <Dialog open={summary()} title="Auswahl" onOpenChange={setSummary} foot={<Button onClick={() => setSummary(false)}>Fertig</Button>}>
        <Facts
          items={[
            { label: "Aufträge", value: selection.count() },
            { label: "Summe", value: euro(total()) },
          ]}
        />
      </Dialog>
      <Dialog
        open={!!detail()}
        title={detail()?.title ?? "Auftrag"}
        meta={detail()?.number}
        onOpenChange={(open) => !open && back()}
        foot={
          <Button icon="arrow-left" onClick={back}>
            Zurück zu Aufträgen
          </Button>
        }
      >
        <Show when={detail()}>
          {(row) => (
            <Facts
              items={[
                { label: "Kunde", value: customer(row()) },
                { label: "Status", value: badge(row()) },
                { label: "Fällig", value: due(row()) },
                { label: "Betrag", value: euro(row().amount) },
              ]}
            />
          )}
        </Show>
      </Dialog>
    </Workspace>
  );
}

export const states = {
  threeColumns: () => <FilteredOrders threeColumns address={`${filtered}&sort=due.desc`} />,
  unfiltered: () => <FilteredOrders address="" />,
  grouped: () => <FilteredOrders address="group=status" />,
  pending: () => <FilteredOrders pending />,
  empty: () => <FilteredOrders address="q=Edelstahl" />,
  loading: () => <FilteredOrders loading />,
  editor: { render: () => <FilteredOrders address="status=open,work" />, press: "Filter Status ist Offen oder In Arbeit bearbeiten" },
};
