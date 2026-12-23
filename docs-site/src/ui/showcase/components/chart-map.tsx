import { Chart } from "@k2b/ui";
import { Canvas, Empty, Failed, Illustration, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const cities = [
  { latitude: 52.52, longitude: 13.405, label: "Berlin", size: 1840 },
  { latitude: 48.137, longitude: 11.575, label: "Munich", size: 1260 },
  { latitude: 47.376, longitude: 8.541, label: "Zurich", size: 720 },
  { latitude: 48.208, longitude: 16.373, label: "Vienna", size: 690 },
  { latitude: 52.37, longitude: 4.895, label: "Amsterdam", size: 410 },
  { latitude: 48.857, longitude: 2.352, label: "Paris", size: 380 },
];

export default showcase(Chart.Map, {
  lead: "Shows where things happen, with the size of each place by its value.",
  start: { content: "data", zoom: 3, interactive: true, size: true, legend: false },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "zoom", min: 0, max: 5 },
    { name: "interactive", label: "Move and zoom" },
    { name: "size", label: "Size by value" },
    "legend",
  ],
  variants: {
    Europe: {},
    World: { zoom: 0 },
    "Same size": { size: false },
    Still: { interactive: false },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  classic: true,
  place: "card",
  height: 440,
  example: (p, retry) => (
    <Section title="Orders by city">
      <Canvas label="Orders by city" height={320}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The places could not be loaded." onRetry={retry} />
        ) : p.content === "empty" ? (
          <Empty illustration={<Illustration name="filter" />} text="No orders yet." />
        ) : (
          <Chart.Map
            style={{ height: "100%" }}
            series={[{ label: "Orders", data: p.size ? cities : cities.map(({ size, ...city }) => city) }]}
            viewport={{ latitude: 49.5, longitude: 9.5, zoom: p.zoom }}
            interactive={p.interactive}
            legend={p.legend}
          />
        )}
      </Canvas>
    </Section>
  ),
});
