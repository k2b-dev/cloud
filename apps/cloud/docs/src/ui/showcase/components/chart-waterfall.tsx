import { Chart } from "@k2b/ui";
import { Canvas, Empty, Failed, Illustration, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const bookings = [
  { label: "Sales", value: 29260 },
  { label: "Stock", value: -14800 },
  { label: "Payroll", value: -9600 },
  { label: "Rent", value: -3200 },
  { label: "Other", value: -1920 },
];
const euro = (amount: number) => amount.toLocaleString("en-GB", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });

export default showcase(Chart.Waterfall, {
  lead: "Explains step by step how one balance becomes the next.",
  start: { content: "data", steps: 5 },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "steps", min: 1, max: 5 },
  ],
  variants: {
    "Whole month": {},
    "So far": { steps: 3 },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  place: "card",
  height: 380,
  example: (p, retry) => (
    <Section title="Cash in October">
      <Canvas label="Cash in October" height={260}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The bookings could not be loaded." onRetry={retry} />
        ) : p.content === "empty" ? (
          <Empty illustration={<Illustration name="filter" />} text="No bookings yet." />
        ) : (
          <Chart.Waterfall
            style={{ height: "100%" }}
            start={{ label: "1 Oct", value: 18800 }}
            steps={bookings.slice(0, p.steps)}
            end={{ label: p.steps === 5 ? "31 Oct" : "So far" }}
            format={euro}
          />
        )}
      </Canvas>
    </Section>
  ),
});
