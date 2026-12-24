import { Chart } from "@k2b/ui";
import { Canvas, Empty, Failed, Illustration, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const limits = [
  { value: 1400, label: "Fine", color: "var(--k2-ok-dot)" },
  { value: 1800, label: "Plan more", color: "var(--k2-warn-dot)" },
  { value: 2000, label: "Full soon", color: "var(--k2-bad-dot)" },
];

export default showcase(Chart.Gauge, {
  lead: "Shows one value within a known range.",
  start: { content: "data", value: 1460, thresholds: true, showNeedle: false },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "value", min: 0, max: 2000, step: 20 },
    { name: "thresholds", label: "Warning ranges" },
    { name: "showNeedle", label: "Needle" },
  ],
  variants: {
    "Within a range": {},
    "Full soon": { value: 1920 },
    Plain: { thresholds: false },
    Needle: { showNeedle: true },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  place: "card",
  height: 360,
  example: (p, retry) => (
    <Section title="Storage">
      <Canvas label="Storage" height={240}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The storage could not be loaded." onRetry={retry} />
        ) : p.content === "empty" ? (
          <Empty illustration={<Illustration name="filter" />} text="No storage yet." />
        ) : (
          <Chart.Gauge
            style={{ height: "100%" }}
            value={p.value}
            min={0}
            max={2000}
            unit="GB"
            thresholds={p.thresholds ? limits : undefined}
            showNeedle={p.showNeedle}
          />
        )}
      </Canvas>
    </Section>
  ),
});
