import { Figures } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

type Report = { errors: number; share: string; requests: string; time: string; apps: string };

const today: Report = { errors: 311, share: "0.68% of 45,530 requests", requests: "45,530", time: "84 ms", apps: "3 failing" };
const perHour = [4, 6, 3, 5, 8, 6, 9, 12, 10, 7, 9, 14, 18, 16, 11, 13, 19, 24, 31, 22, 17, 15, 18, 14];

export default showcase(Figures, {
  lead: "Answers the question of a page with one large number.",
  start: { label: "Server errors", meta: true, trend: true, figures: true, tone: false, href: false, loading: false, known: true },
  options: [
    "label",
    { name: "meta", label: "Second line" },
    { name: "trend", label: "Short history" },
    { name: "figures", label: "Side figures" },
    { name: "tone", label: "App colour" },
    { name: "href", label: "Linked number" },
    "loading",
    { name: "known", label: "Has values" },
  ],
  variants: {
    Complete: {},
    "Number only": { trend: false, figures: false, meta: false },
    "With history": { figures: false },
    "With side figures": { trend: false },
    "App colour": { trend: false, figures: false, tone: true, href: true },
    "First load": { loading: true, known: false, trend: false },
    Refresh: { loading: true },
  },
  place: "pane",
  height: 200,
  example: (p) => {
    const [report] = createSignal<Report | undefined>(p.known ? today : undefined);
    return (
      <Figures
        value={report()?.errors ?? ""}
        label={p.label}
        meta={p.meta ? (report()?.share ?? "") : undefined}
        tone={p.tone ? "app" : undefined}
        href={p.href ? "/errors" : undefined}
        trend={p.trend ? { values: perHour, label: "Errors per hour", from: "14:00", to: "now", status: "bad" } : undefined}
        figures={
          p.figures
            ? [
                { label: "Requests", value: report()?.requests ?? "" },
                { label: "Response time", value: report()?.time ?? "", unit: "median" },
                {
                  label: "Apps",
                  value: report()?.apps ?? "",
                  status: "warn",
                  link: { label: "check", href: "/apps?state=failing" },
                },
              ]
            : undefined
        }
        loading={p.loading}
      />
    );
  },
});
