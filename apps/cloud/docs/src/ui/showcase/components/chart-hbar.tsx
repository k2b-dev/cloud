import { Chart } from "@k2b/ui";
import { Canvas, Failed, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const quarters = ["Q1", "Q2", "Q3", "Q4"];
const orders = [
  { group: "Shop", label: "Computers", values: [35, 36, 50, 43] },
  { group: "Shop", label: "Displays", values: [49, 46, 47, 34] },
  { group: "Web", label: "Keyboards", values: [50, 43, 39, 46] },
  { group: "Web", label: "Network equipment", values: [41, 37, 40, 43] },
];

export default showcase(Chart.Hbar, {
  lead: "Rows with long names, their parts and a total at the end.",
  start: { content: "data", groups: true, legend: true },
  options: [{ name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } }, "groups", "legend"],
  variants: {
    Groups: {},
    "One list": { groups: false },
    "Without legend": { legend: false },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  defaults: { legend: true },
  place: "card",
  height: 420,
  example: (p, retry) => (
    <Section title="Orders by category and channel">
      <Canvas label="Orders by category and channel" height={300}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The orders could not be loaded." onRetry={retry} />
        ) : (
          <Chart.Hbar
            style={{ height: "100%" }}
            series={quarters}
            rows={p.content === "data" ? (p.groups ? orders : orders.map(({ label, values }) => ({ label, values }))) : []}
            legend={p.legend}
            labels={{ empty: "No orders yet" }}
          />
        )}
      </Canvas>
    </Section>
  ),
});
