import { Chart } from "@k2b/ui";
import { showcase } from "../showcase";

/** Subscribers at the end of the last twelve weeks. */
const subscribers = [44120, 44380, 44210, 44690, 45020, 45310, 45180, 45840, 46420, 46910, 47530, 48210];

export default showcase(Chart.Sparkline, {
  lead: "A trend in the space of a word, next to a number or in a table row.",
  start: { area: true, smooth: false, showLast: true, showMinMax: false, weeks: 12 },
  options: [
    "area",
    "smooth",
    { name: "showLast", label: "Last point" },
    { name: "showMinMax", label: "Highest and lowest" },
    { name: "weeks", min: 2, max: 12 },
  ],
  variants: {
    Area: {},
    Line: { area: false },
    Smooth: { smooth: true },
    "Highest and lowest": { showMinMax: true, showLast: false },
  },
  height: 220,
  example: (p) => (
    <Chart.Sparkline
      style={{ width: "160px", height: "40px", color: "var(--k2-blue)" }}
      data={subscribers.slice(-p.weeks)}
      area={p.area}
      smooth={p.smooth}
      showLast={p.showLast}
      showMinMax={p.showMinMax}
    />
  ),
});
