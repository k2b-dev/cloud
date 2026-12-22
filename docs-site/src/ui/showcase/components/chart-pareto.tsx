import { Chart } from "@k2b/ui";
import { Canvas, Failed, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const regions = [
  { label: "North", value: 140000, prev: 120000 },
  { label: "East", value: 105000, prev: 97000 },
  { label: "South", value: 86000, prev: 90000 },
  { label: "West", value: 67000, prev: 60000 },
  { label: "Rest", value: 32000, prev: 29000, rest: true },
];
const euro = (amount: number) => amount.toLocaleString("en-GB", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });

export default showcase(Chart.Pareto, {
  lead: "Ranks categories and shows how few of them make up most of the total.",
  start: { content: "data", rest: true },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "rest", label: "Remaining regions" },
  ],
  variants: {
    Regions: {},
    "Without the rest": { rest: false },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  place: "card",
  height: 420,
  example: (p, retry) => (
    <Section title="Revenue by region">
      <Canvas label="Revenue by region" height={300}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The regions could not be loaded." onRetry={retry} />
        ) : (
          <Chart.Pareto
            style={{ height: "100%" }}
            labels={["2026", "2025"]}
            data={p.content === "data" ? (p.rest ? regions : regions.filter((region) => !region.rest)) : []}
            format={euro}
          />
        )}
      </Canvas>
    </Section>
  ),
});
