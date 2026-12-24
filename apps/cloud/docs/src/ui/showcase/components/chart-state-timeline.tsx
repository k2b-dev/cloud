import { Chart } from "@k2b/ui";
import { Canvas, Failed, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const states = [
  { state: "idle", label: "Idle", color: "var(--k2-n300)" },
  { state: "running", label: "Running", color: "var(--stdlib-chart-c1)" },
  { state: "failed", label: "Failed", color: "var(--k2-bad-dot)" },
];
const jobs = [
  {
    label: "Import",
    intervals: [
      { from: 0, to: 3, state: "idle" },
      { from: 3, to: 7, state: "running", tooltip: "214 orders" },
      { from: 7, to: 12, state: "idle" },
    ],
  },
  {
    label: "Mail sync",
    intervals: [
      { from: 0, to: 5, state: "running" },
      { from: 5, to: 6, state: "failed", tooltip: "The server did not answer" },
      { from: 6, to: 12, state: "running" },
    ],
  },
  {
    label: "Backup",
    intervals: [
      { from: 0, to: 9, state: "idle" },
      { from: 9, to: 11, state: "running" },
      { from: 11, to: 12, state: "idle" },
    ],
  },
];
const time = (hour: number) => `${String(Math.floor(hour)).padStart(2, "0")}:00`;

export default showcase(Chart.StateTimeline, {
  lead: "Shows which state something was in, and for how long.",
  start: { content: "data", interactive: false, now: false, legend: true },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "interactive", label: "Move and zoom" },
    { name: "now", label: "Line for now" },
    "legend",
  ],
  variants: {
    "Half a day": {},
    "Move and zoom": { interactive: true },
    "Line for now": { now: true },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  defaults: { legend: true },
  place: "card",
  height: 340,
  example: (p, retry) => (
    <Section title="Background jobs">
      <Canvas label="Background jobs" height={220}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The jobs could not be loaded." onRetry={retry} />
        ) : (
          <Chart.StateTimeline
            style={{ height: "100%" }}
            rows={p.content === "data" ? jobs : []}
            states={states}
            domain={[0, 12]}
            xAxis={{ format: time }}
            now={p.now ? 10.5 : undefined}
            legend={p.legend}
            interactive={p.interactive}
            labels={{ empty: "No jobs ran today" }}
          />
        )}
      </Canvas>
    </Section>
  ),
});
