import { createSignal, onMount } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Chip, FilterBar, Input, Pane, Table, Tabs, Workspace } from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

const query = defineListQuery({
  key: "orders",
  sort: { fixed: { field: "number", direction: "asc", label: "Number" } },
  search: { label: "Search orders" },
  fields: {
    bids: field.numberRange({ label: "Bids", presets: [{ min: 0, max: 0 }] }),
    category: field.choice({
      label: "Category",
      counts: true,
      options: [
        { value: "home", label: "Home" },
        { value: "table", parent: "home", label: "Tableware" },
        { value: "vase", parent: "table", label: "Vases" },
        { value: "book", label: "Books" },
      ],
    }),
    date: field.dateRange({ label: "Invoice date", presets: [{ value: "last-7d", label: "Last seven days" }] }),
    kind: field.choice({
      label: "Kind",
      multiple: false,
      options: [
        { value: "invoice", label: "Invoice" },
        { value: "offer", label: "Offer" },
      ],
    }),
    status: field.choice({
      label: "Status",
      multiple: false,
      options: [
        { value: "open", label: "Open" },
        { value: "paid", label: "Paid" },
      ],
    }),
    owner: field.choice({
      label: "Owner",
      multiple: false,
      options: [
        { value: "mira", label: "Mira" },
        { value: "jona", label: "Jona" },
      ],
    }),
    year: field.choice({
      label: "Year",
      multiple: false,
      options: [
        { value: "2026", label: "2026" },
        { value: "2025", label: "2025" },
      ],
    }),
    place: field.choice({
      label: "Place",
      multiple: false,
      options: [
        { value: "north", label: "North" },
        { value: "west", label: "West" },
      ],
    }),
  },
});

declare global {
  interface Window {
    __filterSearchRef: () => HTMLInputElement | HTMLTextAreaElement | undefined;
  }
}

export function Demo() {
  let searchInput: HTMLInputElement | HTMLTextAreaElement | undefined;
  onMount(() => {
    window.__filterSearchRef = () => searchInput;
  });
  const [state, setState] = createSignal(query.parse("?kind=invoice&status=open&owner=mira&year=2026&place=north").state);
  return (
    <LocaleProvider locale="en">
      <Workspace>
        <Pane
          label="Orders"
          head={
            <Bar
              start={
                <Tabs
                  items={[
                    { label: "Orders", href: "#orders", current: true },
                    { label: "Archive", href: "#archive" },
                  ]}
                  label="Views"
                />
              }
            />
          }
          status={
            <FilterBar
              query={query}
              counts={{ category: { home: 15, table: 12, vase: 7, book: 2 } }}
              state={state()}
              onChange={setState}
              fields={["kind", "status", "owner", "year", "place"]}
              search={
                <Input
                  ref={(input) => {
                    searchInput = input;
                  }}
                  type="search"
                  icon="search"
                  label="Search orders"
                  placeholder="Search orders"
                  value={state().search ?? ""}
                  onInput={(value) => setState(query.set(state(), "q", value) ?? state())}
                />
              }
              quick={
                <Chip tag onClick={() => setState(query.set(state(), "status", "open") ?? state())}>
                  Due soon
                </Chip>
              }
              results={state().search === "sheet" ? undefined : state().search === "empty" ? "0 orders" : "3 orders"}
              sheetResults={state().search === "sheet" ? "2 orders" : undefined}
              resultsState={state().search === "pending" ? "loading" : state().search === "failed" ? "error" : undefined}
            />
          }
        >
          <Table
            rows={[
              { number: "A-1042", title: "Oak shelves", customer: "North Studio" },
              { number: "A-1047", title: "Kitchen fronts", customer: "River Workshop" },
              { number: "A-1051", title: "Archive cabinet", customer: "Hill Library" },
            ]}
            columns={[
              { title: "Number", width: { fixed: 120 }, cell: (item) => item.number },
              { title: "Order", cell: (item) => item.title },
              { title: "Customer", cell: (item) => item.customer },
            ]}
          />
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
}
