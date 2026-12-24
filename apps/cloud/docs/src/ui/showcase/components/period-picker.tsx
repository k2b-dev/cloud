import { Bar, Illustration, PeriodPicker, Table } from "@k2b/ui/v2";
import { field, type PeriodPreset, type PeriodValue, resolvePeriod } from "@k2b/ui/v2/list-query";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const invoices = [
  { number: "IN-1851", customer: "Northwind", date: "2026-12-17", total: "€380.00" },
  { number: "IN-1848", customer: "Haus am Park", date: "2026-12-14", total: "€1,280.00" },
  { number: "IN-1840", customer: "Falk & Sons", date: "2026-12-09", total: "€3,420.00" },
  { number: "IN-1836", customer: "Galerie Spree", date: "2026-12-02", total: "€760.00" },
  { number: "IN-1829", customer: "Northwind", date: "2026-11-26", total: "€348.00" },
  { number: "IN-1821", customer: "Falk & Sons", date: "2026-11-12", total: "€1,840.00" },
  { number: "IN-1809", customer: "Haus am Park", date: "2026-10-21", total: "€460.00" },
  { number: "IN-1790", customer: "Galerie Spree", date: "2026-09-08", total: "€890.00" },
];

const today = new Date("2026-12-18T09:00:00Z");
const presets: PeriodPreset[] = [
  { value: "this-week", label: "This week" },
  { value: "this-month", label: "This month" },
  { value: "last-month", label: "Last month" },
  { value: "this-quarter", label: "This quarter" },
  { value: "last-quarter", label: "Last quarter" },
  { value: "this-year", label: "This year" },
];
const issued = field.dateRange({ label: "Invoice date", presets, now: today });
const within = (period: PeriodValue | undefined) => {
  const days = resolvePeriod(period, issued);
  return invoices.filter(({ date }) => date >= (days?.from ?? "") && date <= (days?.to ?? "9999"));
};
const day = (key: string) => new Date(key).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

const periods: Record<string, PeriodValue | undefined> = {
  month: { kind: "preset", preset: "this-month" },
  days: { kind: "range", from: "2026-11-23", to: "2026-12-11" },
  since: { kind: "range", from: "2026-11-23" },
};
const read = (name: string) => periods[name];

export default showcase(PeriodPicker<string>, {
  lead: "A button that shows the chosen period and opens a calendar to change it.",
  start: { open: false, value: "days", presets: true, remove: true, openEnded: false, max: false, disabled: false },
  options: [
    { name: "value", label: "Period", values: { days: "Dates", month: "This month", since: "Open end", none: "None" } },
    { name: "presets", label: "Presets" },
    { name: "remove", label: "Can be removed" },
    { name: "openEnded", label: "Open ends" },
    { name: "max", label: "Not after today" },
    "disabled",
  ],
  variants: {
    "Calendar open": { open: true },
    "Without presets": { open: true, presets: false },
    Dates: {},
    Preset: { value: "month" },
    "Open end": { value: "since", openEnded: true },
    "Nothing chosen": { value: "none" },
  },
  opens: "Calendar open",
  place: "pane",
  height: 520,
  example: (p) => {
    const [period, setPeriod] = createSignal(read(p.value));
    return (
      <>
        <Bar
          start={
            <PeriodPicker
              label="Invoice date"
              value={period()}
              onChange={setPeriod}
              onRemove={p.remove ? () => setPeriod(undefined) : undefined}
              presets={p.presets ? presets : undefined}
              openEnded={p.openEnded}
              max={p.max ? "today" : undefined}
              now={today}
              disabled={p.disabled}
            />
          }
        />
        <Table
          label="Invoices"
          rows={within(period())}
          rowKey={(row) => row.number}
          columns={[
            { title: "Invoice", cell: (row) => row.number },
            { title: "Customer", cell: (row) => row.customer, rest: true },
            { title: "Date", cell: (row) => day(row.date) },
            { title: "Total", cell: (row) => row.total, align: "end" },
          ]}
          empty={{ illustration: <Illustration name="calendar" />, text: "No invoice in this period." }}
          phone={(row) => ({ lines: [row.customer, `${row.number} · ${day(row.date)}`], time: row.total })}
        />
      </>
    );
  },
});
