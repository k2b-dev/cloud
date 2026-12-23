import { createSignal, onCleanup, onMount } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import { Table } from "../src/v2/content";
import { Input } from "../src/v2/controls";
import { FilterBar, tableFilters } from "../src/v2/filter-bar";
import { defineListQuery, field } from "../src/v2/list-query";
import { createTableLayout } from "../src/v2/table-layout";
import { tableOrder } from "../src/v2/table-order";

// Midnight in Berlin has already passed. The browser runs on the other side of it.
const clock = { now: new Date("2026-12-19T23:30:00Z"), timeZone: "Europe/Berlin", max: "today" };
const query = defineListQuery({
  key: "invoices",
  fields: {
    invoice: field.dateRange({
      label: "Rechnungsdatum",
      ...clock,
      presets: [
        { value: "this-month", label: "Dieser Monat" },
        { value: "billing", label: "Abrechnung", resolve: (today) => ({ from: "2026-12-15", to: today }) },
        { value: "never", label: "Nie" },
      ],
    }),
    posted: field.dateRange({
      label: "Buchung",
      ...clock,
      maxDays: 7,
      presets: [{ value: "today", label: "Heute" }],
      required: { kind: "preset", preset: "today" },
      quiet: true,
    }),
    delivered: field.dateRange({ label: "Lieferung", ...clock, openEnded: false }),
  },
  search: { label: "Suche" },
  sort: {
    options: { invoice: { label: "Rechnungsdatum" } },
    default: { field: "invoice", direction: "desc" },
  },
});

const InvoiceTable = (props: { search: string }) => {
  const [state, setState] = createSignal(query.parse(props.search).state);
  const onChange = (next: ReturnType<typeof state>) => {
    setState(next);
    history.pushState(null, "", `?${query.serialize(next, location.search)}${location.hash}`);
  };
  onMount(() => {
    const restore = () => setState(query.parse(location.search).state);
    window.addEventListener("popstate", restore);
    onCleanup(() => window.removeEventListener("popstate", restore));
  });
  const filters = tableFilters({ query, state, onChange });
  const order = tableOrder({ query, state, onChange });
  const layout = createTableLayout<string>({
    columns: [
      { id: "number", title: "Rechnung", cell: (number) => number, rest: true, width: { min: 110, default: 210 } },
      {
        id: "date",
        title: "Rechnungsdatum",
        filter: "invoice",
        sort: props.search.includes("fixed=1") ? { direction: "descending", disabled: true, href: "/table" } : order.by("invoice"),
        readOnlyReason: props.search.includes("fixed=1") ? "Gebucht" : undefined,
        width: { min: 150, default: 210 },
        cell: () => "11.12.2026",
      },
      { id: "posted", title: "Buchung", filter: "posted", align: "end", width: { min: 130, default: 178 }, cell: () => "20.12.2026" },
    ],
  });
  return (
    <>
      <FilterBar query={query} state={state()} onChange={onChange} history="manual" />
      <Table label="Rechnungen" rows={["R–110"]} columns={layout} filters={filters} />
    </>
  );
};

export const Invoices = (props: { search: string; path: string }) => {
  const [state, setState] = createSignal(query.parse(props.search).state);
  const bar = {
    query,
    get state() {
      return state();
    },
    onChange: setState,
    history: "push" as const,
  };
  return (
    <LocaleProvider locale="de-DE">
      {props.path === "/table" ? (
        <InvoiceTable search={props.search} />
      ) : props.path === "/search" ? (
        <FilterBar {...bar} search={<Input label="Suche" type="search" value={state().search ?? ""} />} statements="below" />
      ) : (
        <FilterBar {...bar} />
      )}
    </LocaleProvider>
  );
};
