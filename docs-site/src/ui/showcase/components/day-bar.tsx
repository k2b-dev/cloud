import { DayBar, type DaySpan } from "@k2b/ui/v2";
import { showcase } from "../showcase";

/** Hours of the day: 9.5 is 09:30. */
const day: DaySpan[] = [
  { start: 8, end: 9.5, label: "Delivery to North Gallery", color: "#047857" },
  { start: 10, end: 10.75, label: "Team meeting", color: "#7c3aed" },
  { start: 13, end: 15, label: "Visit to the lake house", color: "#047857" },
  { start: 16.5, end: 17, label: "Call with Falk & Sons", color: "#7c3aed" },
];
const full: DaySpan[] = [
  { start: 7, end: 9, label: "Loading", color: "#b45309" },
  { start: 9, end: 12, label: "Delivery to the museum", color: "#047857" },
  { start: 12.5, end: 16, label: "Delivery to the market hall", color: "#047857" },
  { start: 16, end: 19, label: "Return trip", color: "#b45309" },
];

export default showcase(DayBar, {
  lead: "One day as a bar, with its appointments at their time.",
  start: { content: "day", now: 11.25, hours: "work", line: true },
  options: [
    { name: "content", values: { day: "Four appointments", full: "Full day", none: "None" } },
    { name: "line", label: "Line at now" },
    { name: "now", min: 7, max: 20, step: 0.25 },
    { name: "hours", values: { work: "07 to 20", all: "All 24" } },
  ],
  variants: {
    Today: {},
    "Another day": { line: false },
    "Full day": { content: "full", now: 14.5 },
    "No appointments": { content: "none" },
  },
  place: "field",
  height: 200,
  example: (p) => (
    <DayBar
      label={p.content === "none" ? "17 December: no appointments" : "17 December: 4 appointments between 07:00 and 19:00"}
      from={p.hours === "all" ? 0 : 7}
      to={p.hours === "all" ? 24 : 20}
      now={p.line ? p.now : undefined}
      spans={p.content === "day" ? day : p.content === "full" ? full : []}
    />
  ),
});
