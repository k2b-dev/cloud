import { Chart } from "@k2b/ui";
import { Canvas, Empty, Failed, Illustration, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const hours = ["6–9", "9–12", "12–15", "15–18", "18–21", "21–24"];
const week = {
  Mon: [120, 340, 260, 210, 380, 290],
  Tue: [110, 310, 240, 200, 350, 270],
  Wed: [130, 330, 250, 220, 360, 280],
  Thu: [420, 1280, 860, 540, 610, 380],
  Fri: [140, 300, 230, 190, 280, 210],
  Sat: [60, 180, 220, 200, 260, 240],
  Sun: [50, 160, 210, 230, 310, 260],
};
const opens = Object.entries(week).flatMap(([day, values]) => values.map((value, index) => ({ x: hours[index]!, y: day, value })));

export default showcase(Chart.Heatmap, {
  lead: "Colours a table by value, so busy and quiet spots show at once.",
  start: { content: "data", showValues: false, max: 1300 },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "showValues", label: "Values in the cells" },
    { name: "max", label: "Darkest from", min: 400, max: 2000, step: 100 },
  ],
  variants: {
    Colours: {},
    "With values": { showValues: true },
    "Darker sooner": { max: 600 },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  place: "card",
  height: 420,
  example: (p, retry) => (
    <Section title="Newsletter opens by day and time">
      <Canvas label="Newsletter opens by day and time" height={300}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The opens could not be loaded." onRetry={retry} />
        ) : p.content === "empty" ? (
          <Empty illustration={<Illustration name="filter" />} text="No opens yet." />
        ) : (
          <Chart.Heatmap style={{ height: "100%" }} data={opens} showValues={p.showValues} min={0} max={p.max} />
        )}
      </Canvas>
    </Section>
  ),
});
