import { Chart } from "@k2b/ui";
import { Canvas, Failed, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const stock = [
  { label: "Laptops", group: "Computers", value: 24000 },
  { label: "Desktops", group: "Computers", value: 16000 },
  { label: "Workstations", group: "Computers", value: 11000 },
  { label: "Monitors", group: "Displays", value: 13000 },
  { label: "Projectors", group: "Displays", value: 5200 },
  { label: "Routers", group: "Network", value: 9000 },
  { label: "Switches", group: "Network", value: 6400 },
];
const euro = (amount: number) => amount.toLocaleString("en-GB", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });

export default showcase(Chart.Treemap, {
  lead: "Shows many parts of a total as areas, coloured by group.",
  start: { content: "data", legend: true },
  options: [{ name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } }, "legend"],
  variants: {
    Groups: {},
    "Without legend": { legend: false },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  defaults: { legend: true },
  place: "card",
  height: 420,
  example: (p, retry) => (
    <Section title="Stock by category">
      <Canvas label="Stock by category" height={300}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The stock could not be loaded." onRetry={retry} />
        ) : (
          <Chart.Treemap
            style={{ height: "100%" }}
            groups={["Computers", "Displays", "Network"]}
            data={p.content === "data" ? stock : []}
            legend={p.legend}
            format={euro}
            displayWidth={480}
            labels={{ empty: "Nothing in stock" }}
          />
        )}
      </Canvas>
    </Section>
  ),
});
