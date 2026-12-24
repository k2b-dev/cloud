import { Chart } from "@k2b/ui";
import { Canvas, Failed, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const steps = [
  { label: "Visits", value: 12000 },
  { label: "Products", value: 8400 },
  { label: "Basket", value: 3600 },
  { label: "Orders", value: 1800 },
  { label: "Second orders", value: 640 },
];
const cohort = [
  { label: "Invited", value: 200 },
  { label: "With their guests", value: 350 },
  { label: "Came", value: 280 },
];

export default showcase(Chart.Funnel, {
  lead: "Shows how many are left after each step.",
  start: { content: "data", steps: 4, rising: false },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "steps", min: 2, max: 5 },
    { name: "rising", label: "A step that grows" },
  ],
  variants: {
    "Four steps": {},
    "Three steps": { steps: 3 },
    "A step that grows": { rising: true },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  place: "card",
  height: 380,
  example: (p, retry) => (
    <Section title="From visit to order">
      <Canvas label="From visit to order" height={260}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The steps could not be loaded." onRetry={retry} />
        ) : (
          <Chart.Funnel
            style={{ height: "100%" }}
            data={p.content === "data" ? (p.rising ? cohort : steps.slice(0, p.steps)) : []}
            labels={{ empty: "No visits yet" }}
          />
        )}
      </Canvas>
    </Section>
  ),
});
