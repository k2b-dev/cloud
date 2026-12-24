import { Chart } from "@k2b/ui";
import { Empty, Failed, Illustration, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const settlements = [
  {
    label: "October 2026",
    opening: 1200,
    inflows: [{ label: "Orders", value: 8400 }],
    outflows: [
      { label: "Refunds", value: 440 },
      { label: "Fees and shipping", value: 1160 },
      { label: "Payouts", value: 6000 },
    ],
    closing: 2000,
  },
  {
    label: "November 2026",
    opening: 2000,
    inflows: [{ label: "Orders", value: 7200 }],
    outflows: [
      { label: "Fees and shipping", value: 1200 },
      { label: "Payouts", value: 6500 },
    ],
    closing: 1500,
  },
  {
    label: "December 2026",
    opening: 1500,
    inflows: [{ label: "Orders", value: 10300 }],
    outflows: [
      { label: "Fees and shipping", value: 1800 },
      { label: "Payouts", value: 7000 },
    ],
    closing: 3000,
  },
];

export default showcase(Chart.BalanceFlow, {
  lead: "Shows what came in, what went out, and what each month passes on to the next.",
  start: { content: "data", months: 3 },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "months", min: 1, max: 3 },
  ],
  variants: {
    "Three months": {},
    "One month": { months: 1 },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  classic: true,
  place: "card",
  height: 660,
  example: (p, retry) => (
    <Section title="Marketplace settlements">
      {p.content === "loading" ? (
        <Loading />
      ) : p.content === "failed" ? (
        <Failed text="The settlements could not be loaded." onRetry={retry} />
      ) : p.content === "empty" ? (
        <Empty illustration={<Illustration name="filter" />} text="No settlements yet." />
      ) : (
        <Chart.BalanceFlow periods={settlements.slice(-p.months)} currency="EUR" />
      )}
    </Section>
  ),
});
