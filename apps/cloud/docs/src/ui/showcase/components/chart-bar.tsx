import { Chart } from "@k2b/ui";
import { Canvas, Failed, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const quarters = ["Q1", "Q2", "Q3", "Q4"];
const shop = [350, 420, 510, 480];
const lastYear = [310, 390, 440, 460];
const web = [240, 310, 420, 530];
const fairs = [90, 120, 180, 100];

export default showcase(Chart.Bar, {
  lead: "Compares amounts side by side, with one or several values per category.",
  start: { content: "data", series: "1", layout: "grouped", normalize: false, compare: false },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "series", values: ["1", "2", "3"] },
    { name: "layout", values: { grouped: "Side by side", stacked: "Stacked" } },
    { name: "normalize", label: "Shares of 100 %" },
    { name: "compare", label: "Compare with last year" },
  ],
  variants: {
    "One series": {},
    "Side by side": { series: "3" },
    Stacked: { series: "3", layout: "stacked" },
    "Shares of 100 %": { series: "3", layout: "stacked", normalize: true },
    "Last year": { compare: true },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  place: "card",
  height: 380,
  example: (p, retry) => (
    <Section title="Orders by channel">
      <Canvas label="Orders by channel" height={260}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The orders could not be loaded." onRetry={retry} />
        ) : (
          <Chart.Bar
            style={{ height: "100%" }}
            x={p.content === "data" ? quarters : []}
            series={
              p.content === "data"
                ? [
                    { label: "Shop", data: shop },
                    ...(p.series !== "1" ? [{ label: "Web", data: web }] : []),
                    ...(p.series === "3" ? [{ label: "Fairs", data: fairs }] : []),
                  ]
                : []
            }
            layout={p.series === "1" ? undefined : p.layout}
            normalize={p.series !== "1" && p.layout === "stacked" ? p.normalize : undefined}
            compare={p.series === "1" && p.compare ? { label: "Shop last year", data: lastYear } : undefined}
            labels={{ empty: "No orders yet" }}
          />
        )}
      </Canvas>
    </Section>
  ),
});
