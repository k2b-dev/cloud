import { Button, FilterBar, Illustration, Inline, Input, Table, tableOrder } from "@k2b/ui/v2";
import { defineListQuery, field, type ListQueryStateOf, resolvePeriod } from "@k2b/ui/v2/list-query";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const statuses = [
  { value: "open", label: "Open" },
  { value: "work", label: "In work" },
  { value: "done", label: "Done" },
] as const;
type Order = { id: string; title: string; customer: string; status: (typeof statuses)[number]["value"]; due: string; amount: number };

const orders: Order[] = [
  { id: "A-1042", title: "Hallway cupboard", customer: "Haus am Park", status: "open", due: "2026-12-03", amount: 1280 },
  { id: "A-1047", title: "Oak kitchen fronts", customer: "Falk & Sons", status: "work", due: "2026-12-08", amount: 3420 },
  { id: "A-1051", title: "Archive shelving", customer: "Galerie Spree", status: "open", due: "2026-12-11", amount: 760 },
  { id: "A-1055", title: "Ash table top", customer: "Northwind", status: "work", due: "2026-12-15", amount: 380 },
  { id: "A-1059", title: "Coat rack", customer: "Falk & Sons", status: "done", due: "2026-12-16", amount: 1840 },
  { id: "A-1063", title: "Bathroom cabinet", customer: "Haus am Park", status: "open", due: "2026-12-18", amount: 460 },
  { id: "A-1067", title: "Oak wall shelf", customer: "Northwind", status: "done", due: "2026-12-21", amount: 348 },
  { id: "A-1071", title: "Garden bench", customer: "Galerie Spree", status: "work", due: "2027-01-12", amount: 890 },
];

const query = defineListQuery({
  key: "orders",
  fields: {
    status: field.choice({ label: "Status", options: statuses, common: true }),
    amount: field.numberRange({ label: "Amount", unit: "€", common: true }),
    due: field.dateRange({
      label: "Due",
      presets: [
        { value: "this-week", label: "This week" },
        { value: "this-month", label: "This month" },
      ],
      now: new Date("2026-12-18T09:00:00Z"),
    }),
  },
  search: { label: "Order or customer" },
  sort: { options: { due: { label: "Due" }, amount: { label: "Amount" } }, default: { field: "due", direction: "asc" } },
});
type State = ListQueryStateOf<typeof query>;

const read = (address: string) => query.parse(address).state;
/** In an app the server does this with its own query. */
const find = ({ filters, search, sort }: State) => {
  const days = resolvePeriod(filters.due, query.fields.due);
  return orders
    .filter(
      (order) =>
        (!filters.status || filters.status.includes(order.status)) &&
        order.amount >= (filters.amount?.min ?? 0) &&
        order.amount <= (filters.amount?.max ?? Infinity) &&
        order.due >= (days?.from ?? "") &&
        order.due <= (days?.to ?? "9999") &&
        `${order.title} ${order.customer}`.toLowerCase().includes(search?.toLowerCase() ?? ""),
    )
    .sort((a, b) => (sort.field === "amount" ? a.amount - b.amount : a.due.localeCompare(b.due)) * (sort.direction === "asc" ? 1 : -1));
};
const day = (key: string) => new Date(key).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const euro = (amount: number) => `€${amount.toLocaleString("en-GB")}`;
const status = (order: Order) => statuses.find((each) => each.value === order.status)?.label;

export default showcase(FilterBar<typeof query.fields, "due" | "amount", never>, {
  lead: "Shows what a list is filtered by as short statements, and lets people change it.",
  start: { filters: "status=open,work&amount=500..", layout: "statements", quick: false, note: "" },
  options: [
    {
      name: "filters",
      label: "Filters at the start",
      values: {
        "": "None",
        "status=open,work&amount=500..": "Two",
        "status=open,work&amount=300..2000&due=this-month": "Three",
      },
    },
    { name: "layout", values: { statements: "Statements", search: "Search line", fields: "Search and fields", only: "Only what is set" } },
    { name: "quick", label: "Quick filter" },
    "note",
  ],
  variants: {
    "Two filters": {},
    "No filter": { filters: "" },
    "Search line": { layout: "search", filters: "" },
    "Search and filters": { layout: "search" },
    "Fields always visible": { layout: "fields", filters: "status=open" },
    "Only what is set": { layout: "only" },
    "Quick filter": { quick: true, filters: "" },
    "With a note": { filters: "", note: "Imported from the old system on 1 December" },
  },
  place: "pane",
  height: 420,
  example: (p) => {
    const [state, setState] = createSignal(read(p.filters));
    const order = tableOrder({ query, state, onChange: setState });
    const rows = () => find(state());
    const results = () => `${rows().length} ${rows().length === 1 ? "order" : "orders"}`;
    const onlyDone = () => state().filters.status?.join() === "done";
    const search = () => (
      <Input
        type="search"
        icon="search"
        label="Order or customer"
        placeholder="Order or customer"
        value={state().search ?? ""}
        onInput={(text) => setState(query.set(state(), "q", text) ?? state())}
      />
    );
    const quick = () => (
      <Button
        icon="circle-check"
        pressed={onlyDone()}
        onClick={() => setState(onlyDone() ? query.clear(state(), "status") : (query.set(state(), "status", ["done"]) ?? state()))}
      >
        Done
      </Button>
    );
    return (
      <>
        {p.layout === "search" ? (
          <FilterBar
            query={query}
            state={state()}
            onChange={setState}
            history="manual"
            statements="below"
            search={search()}
            results={results()}
            quick={p.quick ? quick() : undefined}
            note={p.note}
          />
        ) : p.layout === "fields" ? (
          <FilterBar
            query={query}
            state={state()}
            onChange={setState}
            history="manual"
            fields={["status", "amount"]}
            search={search()}
            results={results()}
            quick={p.quick ? quick() : undefined}
            note={p.note}
          />
        ) : p.layout === "only" ? (
          <Inline wrap>
            <FilterBar query={query} state={state()} onChange={setState} history="manual" statements="only" results={results()} />
          </Inline>
        ) : (
          <FilterBar
            query={query}
            state={state()}
            onChange={setState}
            history="manual"
            results={results()}
            quick={p.quick ? quick() : undefined}
            note={p.note}
          />
        )}
        <Table
          label="Orders"
          rows={rows()}
          rowKey={(row) => row.id}
          empty={{ illustration: <Illustration name="filter" />, text: "No order matches these filters." }}
          columns={[
            { title: "Order", cell: (row) => row.title, rest: true },
            { title: "Customer", cell: (row) => row.customer },
            { title: "Status", cell: status },
            { title: "Due", cell: (row) => day(row.due), sort: order.by("due") },
            { title: "Amount", cell: (row) => euro(row.amount), sort: order.by("amount"), align: "end" },
          ]}
          phone={(row) => ({ lines: [row.title, `${status(row)} · ${row.customer}`], time: euro(row.amount) })}
        />
      </>
    );
  },
});
