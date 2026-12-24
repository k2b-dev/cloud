import { Chart } from "@k2b/ui";
import { Canvas, Failed, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(Chart.Radar, {
  lead: "Compares the profiles of a few things on the same scale.",
  start: { content: "data", series: "2", legend: true },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "series", values: ["1", "2", "3"] },
    "legend",
  ],
  variants: {
    "Two plans": {},
    "One plan": { series: "1" },
    "Three plans": { series: "3" },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  defaults: { legend: true },
  place: "card",
  height: 420,
  example: (p, retry) => (
    <Section title="Plan scores">
      <Canvas label="Plan scores" height={300}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The scores could not be loaded." onRetry={retry} />
        ) : (
          <Chart.Radar
            style={{ height: "100%" }}
            axes={["Quality", "Speed", "Cost", "Access", "Support"]}
            max={5}
            unit="points"
            series={
              p.content === "data"
                ? [
                    { label: "Basic", data: [2, 4, 5, 3, 2] },
                    ...(p.series !== "1" ? [{ label: "Team", data: [4, 3, 3, 4, 4] }] : []),
                    ...(p.series === "3" ? [{ label: "Studio", data: [5, 5, 1, 5, 5] }] : []),
                  ]
                : []
            }
            legend={p.legend}
          />
        )}
      </Canvas>
    </Section>
  ),
});
