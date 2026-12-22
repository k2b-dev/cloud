import { Chart } from "@k2b/ui";
import { Canvas, Failed, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const campaigns = [
  { label: "Spring", group: "Customers", x: 120, y: 80, size: 400 },
  { label: "Summer", group: "Customers", x: 240, y: 120, size: 900 },
  { label: "Autumn", group: "Customers", x: 400, y: 200, size: 1200 },
  { label: "Trade fair", group: "Partners", x: 180, y: 160, size: 600 },
  { label: "Workshop", group: "Partners", x: 80, y: 130, size: 250 },
];

export default showcase(Chart.Bubble, {
  lead: "Compares things on two measures, with a third as the size of the bubble.",
  start: { content: "data", size: true, averages: false, legend: true },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "size", label: "Size of the bubble" },
    { name: "averages", label: "Average lines" },
    "legend",
  ],
  variants: {
    Campaigns: {},
    "With averages": { averages: true },
    "Same size": { size: false },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  defaults: { legend: true },
  place: "card",
  height: 380,
  example: (p, retry) => (
    <Section title="Campaigns">
      <Canvas label="Campaigns" height={260}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The campaigns could not be loaded." onRetry={retry} />
        ) : (
          <Chart.Bubble
            style={{ height: "100%" }}
            groups={["Customers", "Partners"]}
            data={p.content === "data" ? (p.size ? campaigns : campaigns.map(({ size, ...campaign }) => campaign)) : []}
            xLabel="Visits"
            yLabel="Orders"
            sizeLabel="Recipients"
            averages={p.averages}
            legend={p.legend}
            labels={{ empty: "No campaigns yet" }}
          />
        )}
      </Canvas>
    </Section>
  ),
});
