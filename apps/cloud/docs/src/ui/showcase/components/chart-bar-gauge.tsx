import { Chart } from "@k2b/ui";
import { Canvas, Empty, Failed, Illustration, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const limits = [
  { value: 7, label: "Fine", color: "var(--k2-ok-dot)" },
  { value: 9, label: "Close", color: "var(--k2-warn-dot)" },
  { value: 10, label: "Full", color: "var(--k2-bad-dot)" },
];
const mailboxes = [
  { label: "Support", value: 8.7 },
  { label: "Sales", value: 6.2 },
  { label: "Accounting", value: 4.9 },
  { label: "Office", value: 2.4 },
  { label: "Press", value: 1.8 },
  { label: "Jobs", value: 0.6 },
];

export default showcase(Chart.BarGauge, {
  lead: "Shows how full several things are against the same limit.",
  start: { content: "data", rows: 4, thresholds: true },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "rows", min: 1, max: 6 },
    { name: "thresholds", label: "Warning ranges" },
  ],
  variants: {
    "With warning ranges": {},
    Plain: { thresholds: false },
    "Two rows": { rows: 2 },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  place: "card",
  height: 380,
  example: (p, retry) => (
    <Section title="Mailbox storage">
      <Canvas label="Mailbox storage" height={260}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The mailboxes could not be loaded." onRetry={retry} />
        ) : p.content === "empty" ? (
          <Empty illustration={<Illustration name="filter" />} text="No mailboxes yet." />
        ) : (
          <Chart.BarGauge
            style={{ height: "100%" }}
            data={mailboxes.slice(0, p.rows)}
            min={0}
            max={10}
            unit="GB"
            thresholds={p.thresholds ? limits : undefined}
          />
        )}
      </Canvas>
    </Section>
  ),
});
