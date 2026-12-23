import { Chart } from "@k2b/ui";
import { Canvas, Empty, Failed, Illustration, Loading, Section } from "@k2b/ui/v2";
import { showcase } from "../showcase";

/** One value per day of 2026, busier in the middle of the week. */
const opens = Array.from({ length: 365 }, (_, day): [string, number] => {
  const date = new Date(Date.UTC(2026, 0, day + 1));
  const week = [30, 90, 150, 190, 160, 110, 40][date.getUTCDay()]!;
  return [date.toISOString().slice(0, 10), week + ((day * 37) % 60)];
});
/** The same days against their average. */
const change = opens.map(([day, value]): [string, number] => [day, value - 140]);

export default showcase(Chart.Calendar, {
  lead: "One square per day, so weekly patterns and quiet weeks stand out.",
  start: { content: "data", scale: "sequential", days: 365 },
  options: [
    { name: "content", values: { data: "Data", empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "scale", values: { sequential: "Low to high", diverging: "Below and above zero" } },
    { name: "days", min: 60, max: 365 },
  ],
  variants: {
    "A year": {},
    "Three months": { days: 90 },
    "Below and above zero": { scale: "diverging" },
    Empty: { content: "empty" },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  place: "card",
  height: 300,
  example: (p, retry) => (
    <Section title="Opens per day">
      <Canvas label="Opens per day" height={180}>
        {p.content === "loading" ? (
          <Loading />
        ) : p.content === "failed" ? (
          <Failed text="The days could not be loaded." onRetry={retry} />
        ) : p.content === "empty" ? (
          <Empty illustration={<Illustration name="filter" />} text="No opens yet." />
        ) : (
          <Chart.Calendar
            style={{ height: "100%" }}
            data={p.scale === "diverging" ? change.slice(-p.days) : opens.slice(-p.days)}
            scale={p.scale}
            label="opens"
          />
        )}
      </Canvas>
    </Section>
  ),
});
