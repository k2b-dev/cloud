import { Chart } from "@k2b/ui";
import { Canvas, Failed, Loading, Section } from "@k2b/ui/v2";
import type { ComponentProps } from "solid-js";
import { showcase } from "../showcase";

const nodes: ComponentProps<typeof Chart.Sankey>["nodes"] = [
  { id: "click", label: "Clicked", tone: "blue" },
  { id: "article", label: "Article", tone: "green" },
  { id: "offer", label: "Offer", tone: "violet" },
  { id: "signup", label: "Signed up", tone: "in" },
  { id: "left", label: "Left", tone: "muted" },
];
const links = [
  { source: "click", target: "article", value: 520 },
  { source: "click", target: "offer", value: 280 },
  { source: "article", target: "signup", value: 140 },
  { source: "offer", target: "signup", value: 180 },
  { source: "article", target: "left", value: 320 },
  { source: "offer", target: "left", value: 80 },
];

export default showcase(Chart.Sankey, {
  lead: "Follows amounts from where they start to where they end.",
  start: { content: "data", legend: false },
  options: [{ name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } }, "legend"],
  variants: {
    Paths: {},
    "With legend": { legend: true },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  place: "card",
  height: 420,
  example: (p, retry) => (
    <Section title="Paths after the click">
      <Canvas label="Paths after the click" height={300}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The paths could not be loaded." onRetry={retry} />
        ) : (
          <Chart.Sankey
            style={{ height: "100%" }}
            nodes={p.content === "data" ? nodes : []}
            links={p.content === "data" ? links : []}
            legend={
              p.legend
                ? [
                    { tone: "in", label: "Signed up" },
                    { tone: "muted", label: "Left" },
                  ]
                : undefined
            }
          />
        )}
      </Canvas>
    </Section>
  ),
});
