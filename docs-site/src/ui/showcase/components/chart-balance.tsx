import { BalanceSummary } from "@k2b/ui";
import { showcase } from "../showcase";

export default showcase(BalanceSummary, {
  lead: "One line from the opening balance to the closing balance.",
  start: { start: 18800, in: 29260, out: 29520, words: false },
  options: [
    { name: "start", min: -5000, max: 40000, step: 20 },
    { name: "in", min: 0, max: 40000, step: 20 },
    { name: "out", min: 0, max: 40000, step: 20 },
    { name: "words", label: "Own words" },
  ],
  variants: {
    Month: {},
    "In the red": { start: 1200, in: 4800, out: 9400 },
    "Own words": { words: true },
  },
  classic: true,
  place: "card",
  height: 220,
  example: (p) => (
    <BalanceSummary
      start={p.start}
      in={p.in}
      out={p.out}
      currency="EUR"
      labels={p.words ? { start: "1 October", end: "31 October" } : undefined}
    />
  ),
});
