import { Chart } from "@k2b/ui";
import { Canvas, Failed, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const orders = [
  12, 18, 19, 22, 24, 25, 27, 28, 29, 31, 32, 33, 34, 35, 36, 37, 38, 39, 41, 42, 42, 43, 44, 45, 46, 47, 48, 49, 51, 52, 53, 54, 55, 57,
  58, 59, 61, 62, 64, 66, 68, 69, 71, 73, 76, 78, 81, 84, 88, 92, 97, 104, 112, 125, 141, 168,
];

export default showcase(Chart.Histogram, {
  lead: "Shows how often values fall into each range.",
  start: { content: "data", bins: 9, median: false },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "bins", label: "Ranges", min: 3, max: 18 },
    { name: "median", label: "Median line" },
  ],
  variants: {
    "Nine ranges": {},
    Coarse: { bins: 5 },
    Fine: { bins: 16 },
    "With the median": { median: true },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  place: "card",
  height: 380,
  example: (p, retry) => (
    <Section title="Order values">
      <Canvas label="Order values" height={260}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The orders could not be loaded." onRetry={retry} />
        ) : (
          <Chart.Histogram
            style={{ height: "100%" }}
            data={p.content === "data" ? orders : []}
            bins={p.bins}
            references={p.median ? [{ axis: "x", value: 46, label: "Median" }] : undefined}
            xAxis={{ label: "Euros" }}
            yAxis={{ label: "Orders" }}
            labels={{ empty: "No orders yet" }}
          />
        )}
      </Canvas>
    </Section>
  ),
});
