import { Chart } from "@k2b/ui";
import { Canvas, Failed, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const days = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const opened = [780, 620, 810, 690, 570];
const clicked = [320, 210, 420, 290, 190];
const withGap = [780, 620, null, 690, 570];
const clickedWithGap = [320, 210, null, 290, 190];

export default showcase(Chart.Bar, {
  lead: "Fills a field of dots, so a part of a known total can be counted by eye.",
  start: { content: "data", series: "2", dots: 100, gap: false },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "series", values: ["1", "2"] },
    { name: "dots", min: 20, max: 100, step: 20, label: "Dots per day" },
    { name: "gap", label: "A day without data" },
  ],
  variants: {
    "Two values": {},
    "One value": { series: "1" },
    "Fewer dots": { dots: 40 },
    "A day without data": { gap: true },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  place: "card",
  height: 380,
  example: (p, retry) => (
    <Section title="Newsletter this week">
      <Canvas label="Newsletter this week" height={260}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The deliveries could not be loaded." onRetry={retry} />
        ) : (
          <Chart.Bar
            style={{ height: "100%" }}
            marks="dots"
            layout="nested"
            total={1000}
            dots={p.dots}
            x={p.content === "data" ? days : []}
            series={[
              { label: "Opened", data: p.content === "empty" ? [] : p.gap ? withGap : opened },
              ...(p.series === "2" ? [{ label: "Clicked", data: p.content === "empty" ? [] : p.gap ? clickedWithGap : clicked }] : []),
            ]}
            labels={{ empty: "Nothing sent yet" }}
          />
        )}
      </Canvas>
    </Section>
  ),
});
