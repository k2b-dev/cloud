import { Chart } from "@k2b/ui";
import { Canvas, Failed, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

/** One reading every two hours, from midnight to midnight. */
const readings = (values: number[]) => values.map((y, index) => ({ x: index * 2, y }));
const today = readings([248, 202, 240, 186, 435, 562, 495, 738, 632, 684, 560, 720, 664]);
const yesterday = readings([182, 145, 192, 132, 260, 416, 336, 414, 512, 394, 435, 560, 486]);
const lastWeek = readings([120, 96, 104, 88, 170, 240, 252, 300, 318, 290, 262, 330, 301]);
const range: [number, number][] = [
  [632, 632],
  [620, 748],
  [450, 670],
  [560, 880],
  [470, 858],
];
const time = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

export default showcase(Chart.Line, {
  lead: "Shows how one or more values change over time.",
  start: {
    content: "data",
    series: "2",
    readings: 13,
    area: false,
    points: false,
    smooth: true,
    legend: true,
    limit: false,
    forecast: false,
  },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "series", values: ["1", "2", "3"] },
    { name: "readings", min: 3, max: 13 },
    { name: "area", label: "Filled area" },
    "points",
    "smooth",
    "legend",
    { name: "limit", label: "Limit line" },
    "forecast",
  ],
  variants: {
    Comparison: {},
    "One line": { series: "1", legend: false },
    Area: { series: "1", area: true, legend: false },
    Points: { series: "1", points: true, legend: false },
    Straight: { smooth: false },
    "Three series": { series: "3" },
    "With a limit": { series: "1", limit: true, legend: false },
    Forecast: { series: "1", forecast: true, legend: false },
    "Day so far": { series: "2", readings: 8 },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  defaults: { smooth: true },
  place: "card",
  height: 380,
  example: (p, retry) => (
    <Section title="Requests per minute">
      <Canvas label="Requests per minute" height={260}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The readings could not be loaded." onRetry={retry} />
        ) : (
          <Chart.Line
            style={{ height: "100%" }}
            series={
              p.content === "data"
                ? [
                    { label: "Today", data: p.readings < 13 && !p.forecast ? today.slice(0, p.readings) : today },
                    ...(p.series !== "1" ? [{ label: "Yesterday", data: yesterday }] : []),
                    ...(p.series === "3" ? [{ label: "Last week", data: lastWeek }] : []),
                  ]
                : []
            }
            area={p.area}
            points={p.points}
            smooth={p.smooth}
            legend={p.legend}
            threshold={p.limit ? { value: 600, label: "Limit" } : undefined}
            forecast={p.forecast ? { from: 16, band: range } : undefined}
            marker={p.forecast ? { at: 16, label: "Now" } : undefined}
            xAxis={{ domain: [0, 24], insetEndpointLabels: true, format: time }}
            yAxis={{ domain: [0, 1000], ticks: 5 }}
            labels={{ empty: "No readings for this day" }}
          />
        )}
      </Canvas>
    </Section>
  ),
});
