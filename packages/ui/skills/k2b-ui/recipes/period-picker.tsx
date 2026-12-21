// Recipe: filter invoices by their issue date. The panel owns the draft. Only an applied period changes the figures.
import { addDays, formatDateKey } from "@k2b/stdlib";
import {
  Bar,
  Button,
  Dot,
  Figures,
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

// The server and browser both see 20 December in Berlin. Only the rolling seven days need a custom resolver.
const clock = { now: new Date("2026-12-19T23:30:00Z"), timeZone: "Europe/Berlin", max: "today" };
const presets = [
  { value: "today", label: "Heute" },
  { value: "yesterday", label: "Gestern" },
  { value: "this-week", label: "Diese Woche" },
  {
    value: "last-7-days",
    label: "Letzte 7 Tage",
    resolve: (today) => ({ from: formatDateKey(addDays(clock.now, -6, clock), clock), to: today }),
  },
  { value: "this-month", label: "Dieser Monat" },
  { value: "last-month", label: "Vormonat" },
  { value: "this-quarter", label: "Dieses Quartal" },
  { value: "last-quarter", label: "Vorquartal" },
  { value: "this-year", label: "Dieses Jahr" },
  { value: "last-year", label: "Vorjahr" },
] as const satisfies readonly PeriodPreset[];
type Value = PeriodValue<(typeof presets)[number]["value"]>;
const invoiceDate = field.dateRange({ label: "Rechnungsdatum", presets, ...clock, openEnded: true });
const reportDate = field.dateRange({ label: "Zeitraum", presets, ...clock, maxDays: 92 });

const invoices = [
  { id: "R-0512", date: "2026-12-20", customer: "Papierhaus am Tor", cents: 168_00, paid: false },
  { id: "R-0511", date: "2026-12-17", customer: "Atelier Klee", cents: 327_50, paid: true },
  { id: "R-0510", date: "2026-12-11", customer: "Buchhandlung West", cents: 445_00, paid: false },
  { id: "R-0509", date: "2026-12-07", customer: "Haus am Park", cents: 1_230_00, paid: true },
  { id: "R-0508", date: "2026-12-01", customer: "Galerie Sand", cents: 284_90, paid: false },
  { id: "R-0507", date: "2026-11-29", customer: "Werkstatt Kiesel", cents: 95_00, paid: true },
  { id: "R-0506", date: "2026-11-28", customer: "Atelier Klee", cents: 72_50, paid: true },
  { id: "R-0505", date: "2026-11-23", customer: "Lichtspielhaus Süd", cents: 842_00, paid: true },
  { id: "R-0504", date: "2026-11-11", customer: "Buchhandlung West", cents: 310_00, paid: true },
  { id: "R-0503", date: "2026-11-04", customer: "Gästehaus an der Mühle", cents: 694_00, paid: false },
  { id: "R-0502", date: "2026-10-12", customer: "Papierhaus am Tor", cents: 115_50, paid: true },
  { id: "R-0501", date: "2026-09-18", customer: "Galerie Sand", cents: 478_00, paid: true },
];
const euro = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });
const amount = (cents: number) => euro.format(cents / 100);
const date = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: clock.timeZone });
const issued = (key: string) => date.format(new Date(key));
const within = (value?: Value) => {
  const range = resolvePeriod(value, invoiceDate);
  return invoices.filter((row) => (!range?.from || row.date >= range.from) && (!range?.to || row.date <= range.to));
};
const total = (rows: typeof invoices) => amount(rows.reduce((sum, row) => sum + row.cents, 0));

const searchLabel = "Rechnung oder Kunde suchen";
const query = defineListQuery({
  key: "invoices",
  fields: { rechnungsdatum: invoiceDate },
  search: { label: searchLabel },
  sort: {
    options: { date: { label: invoiceDate.label, directions: ["desc", "asc"] } },
    default: { field: "date", direction: "desc" },
  },
});

export default function Invoices(props: { address?: string; column?: boolean }) {
  const [state, setState] = createSignal(query.parse(props.address ?? "rechnungsdatum=2026-11-11..2026-12-11").state);
  const value = () => state().filters.rechnungsdatum;
  const order = tableOrder({ query, state, onChange: setState });
  const filters = tableFilters({ query, state, onChange: setState });
  const rows = createMemo(() => {
    const needle = state().search?.trim().toLowerCase();
    const matches = within(value()).filter((row) => !needle || `${row.id} ${row.customer}`.toLowerCase().includes(needle));
    return state().sort.direction === "desc" ? matches : matches.reverse();
  });
  const count = () => `${rows().length} von ${invoices.length}`;
  let search: HTMLInputElement | HTMLTextAreaElement | undefined;
  return (
    <Workspace head={<Bar start={<Text type="lead">Rechnungen</Text>} end={<Text weight="medium">{total(rows())}</Text>} />}>
      <Pane
        label="Rechnungen"
        status={
          props.column ? (
            <FilterBar
              query={query}
              state={state()}
              onChange={setState}
              history="manual"
              statements="below"
              results={`${count()} Rechnungen`}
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
          ) : (
            <Bar
              start={
                <PeriodPicker
                  {...invoiceDate}
                  value={value()}
                  onChange={(next) => setState(query.set(state(), "rechnungsdatum", next) ?? state())}
                  onRemove={() => setState(query.clear(state(), "rechnungsdatum"))}
                />
              }
              end={<Text muted>{count()}</Text>}
            />
          )
        }
      >
        <Table
          label="Rechnungen"
          rows={rows()}
          rowKey={(row) => row.id}
          filters={props.column ? filters : undefined}
          empty={{
            illustration: <Illustration name="calendar" />,
            text: "Keine passenden Rechnungen. {action}",
            inlineAction: { label: "Alle anzeigen", onClick: () => setState(query.reset()) },
          }}
          phone={(row) => ({
            lines: [row.customer, `${row.id} · ${issued(row.date)} · ${row.paid ? "Bezahlt" : "Offen"}`],
            time: amount(row.cents),
          })}
          columns={[
            { title: "Rechnung", cell: (row) => row.id, width: { fixed: 120 } },
            {
              id: "date",
              title: invoiceDate.label,
              filter: props.column ? "rechnungsdatum" : undefined,
              sort: order.by("date"),
              cell: (row) => issued(row.date),
              width: { fixed: 200 },
            },
            { title: "Kunde", cell: (row) => row.customer, rest: true },
            { title: "Betrag", cell: (row) => amount(row.cents), align: "end", width: { fixed: 130 } },
            {
              title: "Stand",
              width: { fixed: 120 },
              cell: (row) => (
                <Text>
                  <Dot status={row.paid ? "ok" : "warn"} /> {row.paid ? "Bezahlt" : "Offen"}
                </Text>
              ),
            },
          ]}
        />
      </Pane>
    </Workspace>
  );
}

// A report always needs both dates. Keep the supplied Trigger for placement, keyboard activation and focus return.
const report = () => {
  const [value, setValue] = createSignal<Value>({ kind: "range", from: "2026-10-01", to: "2026-11-30" });
  const [open, setOpen] = createSignal(false);
  const label = (period?: Value) => {
    const range = resolvePeriod(period, reportDate);
    return range?.from && range.to ? date.formatRange(new Date(range.from), new Date(range.to)) : "Zeitraum";
  };
  const previous = createMemo(() => stepPeriod(value(), -1, reportDate));
  const next = createMemo(() => stepPeriod(value(), 1, reportDate));
  const move = (target?: Value) => {
    if (target) setValue(target);
  };
  const rows = createMemo(() => within(value()));
  return (
    <Workspace head={<Bar start={<Text type="lead">Umsatz</Text>} />}>
      <Pane label="Umsatz">
        <Bar
          start={
            <Inline>
              <Button
                icon="chevron-left"
                variant="ghost"
                label={`Voriger Zeitraum, ${label(previous())}`}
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
                  <Trigger aria-label={`Zeitraum ändern, ${label(value())}`}>
                    <Text type="row" icon="calendar">
                      {label(value())}
                    </Text>
                  </Trigger>
                )}
              />
              <Button
                icon="chevron-right"
                variant="ghost"
                label={next() ? `Nächster Zeitraum, ${label(next())}` : "Kein späterer Zeitraum"}
                disabled={!next()}
                onClick={() => move(next())}
              />
            </Inline>
          }
        />
        <Figures
          value={total(rows())}
          label="Rechnungsbetrag"
          meta={rows().length === 1 ? "1 Rechnung" : `${rows().length} Rechnungen`}
          figures={[
            { label: "Bezahlt", value: total(rows().filter((row) => row.paid)) },
            { label: "Offen", value: total(rows().filter((row) => !row.paid)) },
          ]}
        />
      </Pane>
    </Workspace>
  );
};

const edit = "Filter Rechnungsdatum 11. Nov. – 11. Dez. bearbeiten";
export const states = {
  open: { render: () => <Invoices />, press: edit },
  from: () => <Invoices address="rechnungsdatum=2020-01-01.." />,
  until: () => <Invoices address="rechnungsdatum=..2026-11-30" />,
  months: { render: () => <Invoices />, press: [edit, "Dezember 2026"] },
  report,
  column: () => <Invoices column />,
};
