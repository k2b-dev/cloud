import { Chart } from "@k2b/ui";
import { Canvas, Failed, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const costs = [
  { label: "Purchasing", value: 14800 },
  { label: "Staff", value: 9600 },
  { label: "Rent", value: 3200 },
  { label: "Travel", value: 1920 },
  { label: "Software", value: 1180 },
];

export default showcase(Chart.Donut, {
  lead: "Shows the parts of one whole as a ring.",
  start: { content: "data", parts: 4, showLabels: false, legend: true },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "parts", min: 1, max: 5 },
    { name: "showLabels", label: "Labels at the parts" },
    "legend",
  ],
  variants: {
    Legend: {},
    Labels: { showLabels: true, legend: false },
    "Two parts": { parts: 2 },
    "One part": { parts: 1 },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  place: "card",
  height: 400,
  example: (p, retry) => (
    <Section title="Costs in October">
      <Canvas label="Costs in October" height={280}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The costs could not be loaded." onRetry={retry} />
        ) : (
          <Chart.Donut
            style={{ height: "100%" }}
            data={p.content === "data" ? costs.slice(0, p.parts) : []}
            showLabels={p.showLabels}
            legend={p.legend}
            labels={{ empty: "No costs yet" }}
          />
        )}
      </Canvas>
    </Section>
  ),
});
