// Recipe: filter invoices by their issue date. The panel owns the draft. Only an applied period changes the rows.
import { addDays, formatDateKey } from "@k2b/stdlib";
import {
  Bar,
  Button,
  type Column,
  Dot,
  FilterBar,
  Illustration,
  Inline,
  Input,
  Pane,
  PeriodPanel,
  PeriodPicker,
  Table,
  Text,
  tableFilters,
  tableOrder,
  Workspace,
} from "@k2b/ui/v2";
import { defineListQuery, field, type PeriodPreset, type PeriodValue, resolvePeriod, stepPeriod } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal } from "solid-js";

// Server and browser share a fixed clock. Only the rolling seven days need a custom resolver.
const clock = { now: new Date("2026-12-19T23:30:00Z"), timeZone: "Europe/Berlin", max: "today" };
const presets = [
  { value: "today", label: "Today" },
  { value: "yesterday", label: "Yesterday" },
  { value: "this-week", label: "This week" },
  {
    value: "last-7-days",
    label: "Last 7 days",
    resolve: (today) => ({ from: formatDateKey(addDays(clock.now, -6, clock), clock), to: today }),
  },
  { value: "this-month", label: "This month" },
  { value: "last-month", label: "Last month" },
  { value: "this-quarter", label: "This quarter" },
  { value: "last-quarter", label: "Last quarter" },
  { value: "this-year", label: "This year" },
  { value: "last-year", label: "Last year" },
] as const satisfies readonly PeriodPreset[];
type Value = PeriodValue<(typeof presets)[number]["value"]>;
const invoiceDate = field.dateRange({ label: "Invoice date", presets, ...clock, openEnded: true });
const reportDate = field.dateRange({ label: "Period", presets, ...clock, maxDays: 92 });

const invoices = [
  { id: "R-0512", date: "2026-12-20", customer: "Gate Stationers", cents: 168_00, paid: false },
  { id: "R-0511", date: "2026-12-17", customer: "Clover Studio", cents: 327_50, paid: true },
  { id: "R-0510", date: "2026-12-11", customer: "West Bookshop", cents: 445_00, paid: false },
  { id: "R-0509", date: "2026-12-07", customer: "Park House", cents: 1_230_00, paid: true },
  { id: "R-0508", date: "2026-12-01", customer: "Sand Gallery", cents: 284_90, paid: false },
  { id: "R-0507", date: "2026-11-29", customer: "Pebble Workshop", cents: 95_00, paid: true },
  { id: "R-0506", date: "2026-11-28", customer: "Clover Studio", cents: 72_50, paid: true },
  { id: "R-0505", date: "2026-11-23", customer: "South Cinema", cents: 842_00, paid: true },
  { id: "R-0504", date: "2026-11-11", customer: "West Bookshop", cents: 310_00, paid: true },
  { id: "R-0503", date: "2026-11-04", customer: "Mill Guest House", cents: 694_00, paid: false },
  { id: "R-0502", date: "2026-10-12", customer: "Gate Stationers", cents: 115_50, paid: true },
  { id: "R-0501", date: "2026-09-18", customer: "Sand Gallery", cents: 478_00, paid: true },
];
const euro = new Intl.NumberFormat("en-GB", { style: "currency", currency: "EUR" });
const amount = (cents: number) => euro.format(cents / 100);
const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: clock.timeZone });
const issued = (key: string) => date.format(new Date(key));
const within = (value?: Value) => {
  const range = resolvePeriod(value, invoiceDate);
  return invoices.filter((row) => (!range?.from || row.date >= range.from) && (!range?.to || row.date <= range.to));
};

// Both screens show the same invoices. The date column stands between these, because only one of them can filter by it.
type Invoice = (typeof invoices)[number];
const phone = (row: Invoice) => ({
  lines: [row.customer, `${row.id} · ${issued(row.date)} · ${row.paid ? "Paid" : "Open"}`] as [string, string],
  time: amount(row.cents),
});
const invoiceNumber: Column<Invoice> = { title: "Invoice", cell: (row) => row.id, width: { fixed: 120 } };
const details: Column<Invoice>[] = [
  { title: "Customer", cell: (row) => row.customer, rest: true },
  { title: "Amount", cell: (row) => amount(row.cents), align: "end", width: { fixed: 130 } },
  {
    title: "Status",
    width: { fixed: 120 },
    cell: (row) => (
      <Text>
        <Dot status="neutral" /> {row.paid ? "Paid" : "Open"}
      </Text>
    ),
  },
];

const searchLabel = "Search invoice or customer";
const query = defineListQuery({
  key: "invoices",
  fields: { "invoice-date": invoiceDate },
  search: { label: searchLabel },
  sort: {
    options: { date: { label: invoiceDate.label, directions: ["desc", "asc"] } },
    default: { field: "date", direction: "desc" },
  },
});

export default function Invoices(props: { address?: string; column?: boolean }) {
  const [state, setState] = createSignal(query.parse(props.address ?? "invoice-date=2026-11-11..2026-12-11").state);
  const value = () => state().filters["invoice-date"];
  const order = tableOrder({
    query,
    state,
    href: (next) => `?${query.serialize(next)}`,
    onChange: (next: ReturnType<typeof state>) => {
      setState(next);
    },
  });
  const filters = tableFilters({ query, state, onChange: setState });
  const rows = createMemo(() => {
    const needle = state().search?.trim().toLowerCase();
    const matches = within(value()).filter((row) => !needle || `${row.id} ${row.customer}`.toLowerCase().includes(needle));
    return state().sort.direction === "desc" ? matches : matches.reverse();
  });
  const count = () => `${rows().length} of ${invoices.length}`;
  let search: HTMLInputElement | HTMLTextAreaElement | undefined;
  return (
    <Workspace>
      <Pane
        label="Invoices"
        controls={
          props.column && (
            <FilterBar
              query={query}
              state={state()}
              onChange={setState}
              history="manual"
              statements="below"
              results={`${count()} invoices`}
              search={
                <Input
                  ref={search}
                  type="search"
                  icon="search"
                  label={searchLabel}
                  placeholder={searchLabel}
                  value={state().search ?? ""}
                  onInput={(text) => {
                    const next = query.set(state(), "q", text);
                    if (next) setState(next);
                    else if (search) search.value = state().search ?? "";
                  }}
                />
              }
            />
          )
        }
        status={
          !props.column && (
            <Bar
              start={
                <PeriodPicker
                  {...invoiceDate}
                  value={value()}
                  onChange={(next) => setState(query.set(state(), "invoice-date", next) ?? state())}
                  onRemove={() => setState(query.clear(state(), "invoice-date"))}
                />
              }
              end={<Text muted>{count()}</Text>}
            />
          )
        }
      >
        <Table
          label="Invoices"
          rows={rows()}
          empty={
            state().search
              ? {
                  fill: true,
                  illustration: <Illustration name="search" />,
                  text: `No results for “${state().search}”. You can {action}.`,
                  inlineAction: {
                    label: "clear the search",
                    onClick: () => {
                      setState(query.set(state(), "q", "") ?? state());
                      // The words leave with the empty state, so the search takes the focus.
                      search?.focus();
                    },
                  },
                }
              : {
                  fill: true,
                  illustration: <Illustration name="filter" />,
                  text: "No invoices match these filters. You can {action}.",
                  inlineAction: { label: "clear the filters", onClick: () => setState(query.clear(state(), "invoice-date")) },
                }
          }
          rowKey={(row) => row.id}
          filters={props.column ? filters : undefined}
          phone={phone}
          columns={[
            invoiceNumber,
            {
              id: "date",
              title: invoiceDate.label,
              filter: props.column ? "invoice-date" : undefined,
              sort: order.by("date"),
              cell: (row) => issued(row.date),
              width: { fixed: 200 },
            },
            ...details,
          ]}
        />
      </Pane>
    </Workspace>
  );
}

// A report of invoices always needs both dates. Its content is the list, so no total stands above it.
// Keep the supplied Trigger for placement, keyboard activation and focus return.
const report = () => {
  const [value, setValue] = createSignal<Value>({ kind: "range", from: "2026-10-01", to: "2026-11-30" });
  const [open, setOpen] = createSignal(false);
  const label = (period?: Value) => {
    const range = resolvePeriod(period, reportDate);
    return range?.from && range.to ? date.formatRange(new Date(range.from), new Date(range.to)) : "Period";
  };
  const previous = createMemo(() => stepPeriod(value(), -1, reportDate));
  const next = createMemo(() => stepPeriod(value(), 1, reportDate));
  const move = (target?: Value) => {
    if (target) setValue(target);
  };
  const rows = createMemo(() => within(value()));
  return (
    <Workspace>
      <Pane
        label="Invoice report"
        status={
          <Bar
            start={
              <Inline>
                <Button
                  icon="chevron-left"
                  variant="ghost"
                  label={`Previous period, ${label(previous())}`}
                  disabled={!previous()}
                  onClick={() => move(previous())}
                />
                <PeriodPanel
                  {...reportDate}
                  value={value()}
                  onChange={setValue}
                  open={open()}
                  onOpenChange={setOpen}
                  trigger={(Trigger) => (
                    <Trigger aria-label={`Change period, ${label(value())}`}>
                      <Text type="row" icon="calendar">
                        {label(value())}
                      </Text>
                    </Trigger>
                  )}
                />
                <Button
                  icon="chevron-right"
                  variant="ghost"
                  label={next() ? `Next period, ${label(next())}` : "No later period"}
                  disabled={!next()}
                  onClick={() => move(next())}
                />
              </Inline>
            }
          />
        }
      >
        <Table
          label="Invoices"
          rows={rows()}
          empty={{ fill: true, illustration: <Illustration name="filter" />, text: "There are no invoices in this period." }}
          rowKey={(row) => row.id}
          phone={phone}
          columns={[invoiceNumber, { title: invoiceDate.label, cell: (row) => issued(row.date), width: { fixed: 200 } }, ...details]}
        />
      </Pane>
    </Workspace>
  );
};

const edit = "Edit filter Invoice date 11 Nov – 11 Dec";
export const states = {
  open: { render: () => <Invoices />, press: edit },
  from: () => <Invoices address="invoice-date=2020-01-01.." />,
  until: () => <Invoices address="invoice-date=..2026-11-30" />,
  months: { render: () => <Invoices />, press: [edit, "December 2026"] },
  report,
  column: () => <Invoices column />,
};
