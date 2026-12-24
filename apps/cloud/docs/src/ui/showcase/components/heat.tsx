import { Heat, type HeatDay } from "@k2b/ui/v2";
import { showcase } from "../showcase";

/** One entry per day from 15 December 2025 to 17 December 2026, with quiet weekends. */
const year: HeatDay[] = Array.from({ length: 368 }, (_, index) => ({
  date: new Date(Date.UTC(2025, 11, 15 + index)).toISOString().slice(0, 10),
  count: index % 7 > 4 ? index % 3 : ((index * 37) % 11) + (index % 7 === 0 ? 6 : 1),
}));
const recent = year.slice(-52);
const peak = year.map((day) => (day.date === "2026-06-09" ? { ...day, count: 240 } : day));
const number = new Intl.NumberFormat("en-GB");
const received = (count: number) => (count === 1 ? "1 message" : `${number.format(count)} messages`);

export default showcase(Heat, {
  lead: "A year of days as a picture: the more happened, the stronger the colour.",
  start: { content: "year", color: "", summary: true, detail: false },
  options: [
    { name: "content", values: { year: "A year", recent: "The last weeks", peak: "One busy day", none: "Nothing yet" } },
    {
      name: "color",
      values: { "": "App", "var(--k2-data-emerald)": "Emerald", "var(--k2-data-violet)": "Violet", "var(--k2-data-orange)": "Orange" },
    },
    { name: "summary", label: "Line above" },
    { name: "detail", label: "Second line in the hint" },
  ],
  variants: {
    "A year": {},
    "Own colour": { color: "var(--k2-data-emerald)" },
    "The last weeks": { content: "recent" },
    "One busy day": { content: "peak", color: "var(--k2-data-orange)" },
    "Nothing yet": { content: "none" },
  },
  place: "card",
  height: 260,
  example: (p) => (
    <Heat
      label="Messages per day"
      days={p.content === "year" ? year : p.content === "recent" ? recent : p.content === "peak" ? peak : []}
      today="2026-12-17"
      unit={received}
      summary={p.summary ? ({ total, days }) => `${received(total)} in ${days} days` : undefined}
      detail={p.detail ? (date) => (date === "2026-12-17" ? "Until 09:30" : undefined) : undefined}
      color={p.color || undefined}
    />
  ),
});
