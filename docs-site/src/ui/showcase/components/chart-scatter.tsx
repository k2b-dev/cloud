import { Chart } from "@k2b/ui";
import { Canvas, Failed, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const points = (values: [number, number][]) => values.map(([x, y]) => ({ x, y }));
const standard = points([
  [2, 2.1],
  [4, 2.4],
  [5, 2.2],
  [8, 2.9],
  [11, 3.1],
  [14, 3.3],
  [18, 3.8],
  [21, 4.1],
  [26, 4],
  [30, 4.6],
]);
const express = points([
  [1, 1],
  [3, 1.1],
  [6, 1.2],
  [9, 1.4],
  [12, 1.3],
  [15, 1.7],
  [19, 1.9],
  [24, 2.2],
]);

export default showcase(Chart.Scatter, {
  lead: "Shows whether two measures belong together, one point per thing.",
  start: { content: "data", series: "2", trendline: false, promise: false, legend: true },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "series", values: ["1", "2"] },
    { name: "trendline", label: "Trend line" },
    { name: "promise", label: "Reference line" },
    "legend",
  ],
  variants: {
    "Two groups": {},
    "With a trend": { series: "1", trendline: true, legend: false },
    "With a reference": { promise: true },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  place: "card",
  height: 380,
  example: (p, retry) => (
    <Section title="Order size and delivery time">
      <Canvas label="Order size and delivery time" height={260}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The orders could not be loaded." onRetry={retry} />
        ) : (
          <Chart.Scatter
            style={{ height: "100%" }}
            series={
              p.content === "data"
                ? [{ label: "Standard", data: standard }, ...(p.series === "2" ? [{ label: "Express", data: express }] : [])]
                : []
            }
            trendline={p.trendline}
            legend={p.legend}
            references={p.promise ? [{ value: 3, label: "Promised" }] : undefined}
            xAxis={{ label: "Items per order" }}
            yAxis={{ label: "Days" }}
            labels={{ empty: "No orders yet" }}
          />
        )}
      </Canvas>
    </Section>
  ),
});
