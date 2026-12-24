import { Bar, Button, Illustration, Inline, PeriodPanel, Table, Text } from "@k2b/ui/v2";
import { field, type PeriodValue, resolvePeriod, stepPeriod } from "@k2b/ui/v2/list-query";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const today = new Date("2026-12-18T09:00:00Z");
const presets = [
  { value: "this-month", label: "This month" },
  { value: "last-month", label: "Last month" },
  { value: "this-quarter", label: "This quarter" },
  { value: "last-quarter", label: "Last quarter" },
] as const;
/** Any two days up to today, or at most 92 of them. */
const free = field.dateRange({ label: "Report period", presets, now: today, max: "today", openEnded: false });
const limited = field.dateRange({ label: "Report period", presets, now: today, max: "today", maxDays: 92 });

type Period = PeriodValue<(typeof presets)[number]["value"]>;
const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });
const words = (period: Period) => {
  const days = resolvePeriod(period, free);
  return days?.from && days.to ? date.formatRange(new Date(days.from), new Date(days.to)) : "Choose a period";
};

const sales = [
  { week: "2026-12-14", orders: 9, revenue: 4180 },
  { week: "2026-12-07", orders: 14, revenue: 7320 },
  { week: "2026-11-30", orders: 11, revenue: 5060 },
  { week: "2026-11-23", orders: 12, revenue: 6240 },
  { week: "2026-11-09", orders: 8, revenue: 3890 },
  { week: "2026-10-26", orders: 10, revenue: 4760 },
  { week: "2026-10-12", orders: 7, revenue: 3150 },
  { week: "2026-09-28", orders: 13, revenue: 6980 },
  { week: "2026-09-14", orders: 6, revenue: 2740 },
];
const within = (period: Period) => {
  const days = resolvePeriod(period, free);
  return sales.filter(({ week }) => week >= (days?.from ?? "") && week <= (days?.to ?? "9999"));
};
const euro = (amount: number) => `€${amount.toLocaleString("en-GB")}`;

export default showcase(PeriodPanel<string>, {
  lead: "The calendar for a period behind a button of your own, such as the heading of a report.",
  start: { open: false, look: "button", arrows: false, limit: false, disabled: false },
  options: [
    { name: "look", label: "Trigger", values: { button: "Button", heading: "Heading" } },
    { name: "arrows", label: "Previous and next" },
    { name: "limit", label: "At most 92 days" },
    "disabled",
  ],
  variants: {
    "Panel open": { open: true },
    Button: {},
    Heading: { look: "heading" },
    "With arrows": { arrows: true },
  },
  opens: "Panel open",
  place: "pane",
  height: 520,
  example: (p) => {
    const [period, setPeriod] = createSignal<Period>({ kind: "range", from: "2026-10-01", to: "2026-11-30" });
    const move = (steps: -1 | 1) => setPeriod(stepPeriod(period(), steps, free) ?? period());
    const panel = () => (
      <PeriodPanel
        {...(p.limit ? limited : free)}
        value={period()}
        onChange={setPeriod}
        disabled={p.disabled}
        trigger={(Trigger) => (
          <Trigger>
            {p.look === "heading" ? <Text type="lead">{words(period())}</Text> : <Text icon="calendar">{words(period())}</Text>}
          </Trigger>
        )}
      />
    );
    return (
      <>
        <Bar
          start={
            p.arrows ? (
              <Inline>
                <Button variant="ghost" icon="chevron-left" label="Previous period" onClick={() => move(-1)} />
                {panel()}
                <Button
                  variant="ghost"
                  icon="chevron-right"
                  label="Next period"
                  disabled={!stepPeriod(period(), 1, free)}
                  onClick={() => move(1)}
                />
              </Inline>
            ) : (
              panel()
            )
          }
        />
        <Table
          label="Sales"
          rows={within(period())}
          rowKey={(row) => row.week}
          columns={[
            { title: "Week from", cell: (row) => date.format(new Date(row.week)), rest: true },
            { title: "Orders", cell: (row) => row.orders, align: "end" },
            { title: "Revenue", cell: (row) => euro(row.revenue), align: "end" },
          ]}
          empty={{ illustration: <Illustration name="calendar" />, text: "No sales in this period." }}
          phone={(row) => ({ lines: [date.format(new Date(row.week)), `${row.orders} orders`], time: euro(row.revenue) })}
        />
      </>
    );
  },
});
