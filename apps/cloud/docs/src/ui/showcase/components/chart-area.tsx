import { Chart } from "@k2b/ui";
import { Canvas, Failed, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun"];
const subscriptions = [12000, 14000, 13000, 15000, 17000, 18000];
const projects = [18000, 16000, 17000, 14000, 13000, 12000];
const training = [4000, 5000, 6000, 5000, 6000, 8000];
const euro = (amount: number) => amount.toLocaleString("en-GB", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });

export default showcase(Chart.Area, {
  lead: "Shows how the parts of a total change over time.",
  start: { content: "data", sources: "3", normalize: false, legend: true },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "sources", values: ["2", "3"] },
    { name: "normalize", label: "Shares of 100 %" },
    "legend",
  ],
  variants: {
    Stacked: {},
    "Shares of 100 %": { normalize: true },
    "Two sources": { sources: "2" },
    "Without legend": { legend: false },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  defaults: { legend: true },
  place: "card",
  height: 380,
  example: (p, retry) => (
    <Section title="Sales by source">
      <Canvas label="Sales by source" height={260}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The sales could not be loaded." onRetry={retry} />
        ) : (
          <Chart.Area
            style={{ height: "100%" }}
            layout="stacked"
            x={months}
            series={
              p.content === "data"
                ? [
                    { label: "Subscriptions", data: subscriptions },
                    { label: "Projects", data: projects },
                    ...(p.sources === "3" ? [{ label: "Training", data: training }] : []),
                  ]
                : []
            }
            normalize={p.normalize}
            legend={p.legend}
            format={euro}
            labels={{ empty: "No sales yet" }}
          />
        )}
      </Canvas>
    </Section>
  ),
});
