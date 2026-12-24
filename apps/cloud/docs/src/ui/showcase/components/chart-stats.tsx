import { StatCell, StatGrid } from "@k2b/ui";
import { showcase } from "../showcase";

const subscribers = [38900, 39800, 40500, 41400, 42200, 42800, 43300, 43700, 44000, 44300, 44560, 48210];

export default showcase(StatGrid, {
  lead: "Key figures side by side, each with its change.",
  start: { content: "data", variant: "tiles", icons: true, change: true, trend: true },
  options: [
    { name: "content", values: { data: "Data", loading: "Loading", failed: "Failed" } },
    { name: "variant", values: { tiles: "Tiles", plain: "Plain" } },
    "icons",
    { name: "change", label: "Change" },
    { name: "trend", label: "Trend" },
  ],
  variants: {
    Tiles: {},
    Plain: { variant: "plain", icons: false, trend: false },
    "Only numbers": { icons: false, change: false, trend: false },
    Loading: { content: "loading" },
    Failed: { content: "failed" },
  },
  defaults: { variant: "tiles" },
  classic: true,
  place: "card",
  height: 300,
  example: (p, retry) => (
    <StatGrid variant={p.variant} columns={3}>
      <StatCell
        label="Subscribers"
        icon={p.icons ? "ti ti-users" : undefined}
        tone={p.icons ? "blue" : undefined}
        value={p.content === "data" ? "48,210" : null}
        status={p.content === "loading" ? "loading" : p.content === "failed" ? "error" : undefined}
        onRetry={p.content === "failed" ? retry : undefined}
        delta={p.change ? { value: 0.082, better: "up" } : undefined}
        compare={p.change ? { label: "Last month", value: 44560 } : undefined}
        trend={p.trend ? subscribers : undefined}
      />
      <StatCell
        label="Open rate"
        icon={p.icons ? "ti ti-mail-opened" : undefined}
        tone={p.icons ? "emerald" : undefined}
        value={p.content === "loading" ? null : "49.2 %"}
        status={p.content === "loading" ? "loading" : undefined}
        delta={p.change ? { value: 0.031, unit: "points", better: "up" } : undefined}
        compare={p.change ? { label: "Last month", value: "46.1 %" } : undefined}
      />
      <StatCell
        label="Unsubscribed"
        icon={p.icons ? "ti ti-user-minus" : undefined}
        tone={p.icons ? "zinc" : undefined}
        value={p.content === "loading" ? null : 182}
        status={p.content === "loading" ? "loading" : undefined}
        delta={p.change ? { value: -0.125, better: "down" } : undefined}
        compare={p.change ? { label: "Last month", value: 208 } : undefined}
      />
    </StatGrid>
  ),
});
