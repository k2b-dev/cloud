import { Chart } from "@k2b/ui";
import { Canvas } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const months = [11200, 12900, 12100, 14300, 15960, 18420];
const euro = (amount: number) => amount.toLocaleString("en-GB", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });

export default showcase(Chart.Stat, {
  lead: "One number with its change and a small trend.",
  start: { value: 18420, trend: "up", change: true, sparkline: true },
  options: [
    { name: "value", min: 0, max: 30000, step: 10 },
    { name: "change", label: "Change" },
    { name: "trend", label: "Reads as" },
    { name: "sparkline", label: "Trend" },
  ],
  variants: {
    "With a trend": {},
    "Without a trend": { sparkline: false },
    "Only the number": { change: false, sparkline: false },
    Neutral: { trend: "neutral" },
    Worse: { trend: "down", value: 9100 },
  },
  place: "field",
  height: 260,
  example: (p) => (
    <Canvas label="Revenue" height={150}>
      <Chart.Stat
        style={{ height: "100%" }}
        label="Revenue in October"
        value={p.value}
        format={euro}
        delta={p.change ? p.value - 15960 : undefined}
        deltaFormat={euro}
        trend={p.change ? p.trend : undefined}
        sparkline={p.sparkline ? [...months.slice(0, 5), p.value] : undefined}
      />
    </Canvas>
  ),
});
