import { RangeBar, Table } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const week = [
  { day: "Mon", low: -4, high: 1 },
  { day: "Tue", low: -2, high: 3 },
  { day: "Wed", low: 0, high: 6 },
  { day: "Thu", low: 3, high: 9 },
  { day: "Fri", low: 5, high: 11 },
];
/** Cold to warm. */
const warmth = [
  { at: -4, color: "var(--k2-data-blue)" },
  { at: 4, color: "var(--k2-data-emerald)" },
  { at: 11, color: "var(--k2-data-orange)" },
];
const hours = [
  { day: "Mon", open: "08–12, 14–18", ranges: [8, 14].map((from) => ({ from, to: from + 4 })) },
  { day: "Tue", open: "08–12, 14–18", ranges: [8, 14].map((from) => ({ from, to: from + 4 })) },
  { day: "Wed", open: "08–12", ranges: [{ from: 8, to: 12 }] },
  { day: "Thu", open: "10–20", ranges: [{ from: 10, to: 20 }] },
  { day: "Fri", open: "Closed", ranges: [] },
];

export default showcase(RangeBar, {
  lead: "Shows from where to where a value goes, on one scale for the whole list.",
  start: { content: "week", colors: true, lowest: -4, highest: 11 },
  options: [
    { name: "content", values: { week: "Temperatures", hours: "Opening hours" } },
    { name: "colors", label: "Colours by value" },
    { name: "lowest", label: "Start of the scale", min: -10, max: 0 },
    { name: "highest", label: "End of the scale", min: 5, max: 25 },
  ],
  variants: {
    Temperatures: {},
    "One colour": { colors: false },
    "Wider scale": { lowest: -10, highest: 25 },
    "Opening hours": { content: "hours" },
  },
  place: "card",
  height: 300,
  example: (p) =>
    p.content === "week" ? (
      <Table
        label="Temperatures this week"
        head={false}
        columns={[
          { title: "Day", width: { fixed: 64 }, cell: (day) => day.day },
          { title: "Low", width: { fixed: 56 }, align: "end", cell: (day) => `${day.low}°` },
          {
            title: "Range",
            rest: true,
            cell: (day) => (
              <RangeBar from={day.low} to={day.high} domain={[p.lowest, p.highest]} stops={p.colors ? warmth : undefined} decorative />
            ),
          },
          { title: "High", width: { fixed: 64 }, align: "end", cell: (day) => `${day.high}°` },
        ]}
        rows={week}
      />
    ) : (
      <Table
        label="Opening hours"
        head={false}
        columns={[
          { title: "Day", width: { fixed: 64 }, cell: (day) => day.day },
          { title: "Range", rest: true, cell: (day) => <RangeBar ranges={day.ranges} domain={[6, 22]} decorative /> },
          { title: "Hours", width: { fixed: 136 }, align: "end", cell: (day) => day.open },
        ]}
        rows={hours}
      />
    ),
});
