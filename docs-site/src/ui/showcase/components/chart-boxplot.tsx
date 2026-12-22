import { Chart } from "@k2b/ui";
import { Canvas, Failed, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const carriers = [
  { label: "Falk Express", values: [1.2, 1.5, 1.8, 2, 2.1, 2.3, 2.4, 2.6, 2.9, 3.1, 3.4, 6.2] },
  { label: "City Parcel", values: [1.9, 2.2, 2.5, 2.7, 2.8, 3, 3.2, 3.5, 3.6, 3.9, 4.2, 4.4] },
  { label: "Nordpost", values: [0.9, 1, 1.1, 1.2, 1.3, 1.3, 1.4, 1.6, 1.7, 1.9, 4.8, 5.1] },
  { label: "Pickup", values: [0.5, 0.6, 0.8, 0.9, 1, 1, 1.1, 1.2, 1.4, 1.5, 1.6, 1.8] },
];

export default showcase(Chart.Boxplot, {
  lead: "Compares how widely the values of several groups spread.",
  start: { content: "data", groups: 4, showOutliers: true, colorByBox: false, target: false },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "groups", min: 1, max: 4 },
    { name: "showOutliers", label: "Outliers" },
    { name: "colorByBox", label: "A colour per group" },
    { name: "target", label: "Target line" },
  ],
  variants: {
    Carriers: {},
    "With a target": { target: true },
    Colours: { colorByBox: true },
    "Without outliers": { showOutliers: false },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  defaults: { showOutliers: true },
  place: "card",
  height: 380,
  example: (p, retry) => (
    <Section title="Days until delivery">
      <Canvas label="Days until delivery" height={260}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The deliveries could not be loaded." onRetry={retry} />
        ) : (
          <Chart.Boxplot
            style={{ height: "100%" }}
            groups={p.content === "data" ? carriers.slice(0, p.groups) : []}
            showOutliers={p.showOutliers}
            colorByBox={p.colorByBox}
            references={p.target ? [{ value: 3, label: "Target" }] : undefined}
            yAxis={{ label: "Days" }}
            labels={{ empty: "No deliveries yet" }}
          />
        )}
      </Canvas>
    </Section>
  ),
});
