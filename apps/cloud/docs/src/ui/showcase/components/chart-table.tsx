import { DataTable } from "@k2b/ui";
import { showcase } from "../showcase";

type Campaign = { name: string; status: string; sent: string; opened: number | null; revenue: number | null };

const campaigns: Campaign[] = [
  { name: "Autumn selection", status: "sending", sent: "2026-11-06", opened: 0.314, revenue: 2140 },
  { name: "New in stock", status: "delivered", sent: "2026-10-22", opened: 0.526, revenue: 6380 },
  { name: "Weekly letter 44", status: "delivered", sent: "2026-10-29", opened: 0.492, revenue: 4610 },
  { name: "Clearance", status: "delivered", sent: "2026-10-02", opened: 0.503, revenue: 5120 },
  { name: "Trade fair invitation", status: "scheduled", sent: "2026-11-12", opened: null, revenue: null },
];

export default showcase(DataTable<Campaign>, {
  lead: "Exact values for a chart or a chat answer. In a list of your app, use Table.",
  start: { content: "data", bars: true, groups: false, density: "normal" },
  options: [
    { name: "content", values: { data: "Data", loading: "Loading", empty: "Empty" } },
    { name: "bars", label: "Bars for shares" },
    { name: "groups", label: "Groups" },
    { name: "density", values: { normal: "Normal", compact: "Compact" } },
  ],
  variants: {
    Campaigns: {},
    Groups: { groups: true },
    Compact: { density: "compact" },
    Loading: { content: "loading" },
    Empty: { content: "empty" },
  },
  defaults: { density: "normal" },
  classic: true,
  place: "card",
  height: 380,
  example: (p) => (
    <DataTable
      ariaLabel="Campaigns"
      surface="plain"
      density={p.density}
      rows={p.content === "data" ? campaigns : []}
      loading={p.content === "loading"}
      empty="No campaign sent yet."
      groupBy={p.groups ? "status" : undefined}
      columns={[
        { id: "name", header: "Campaign", value: "name" },
        {
          id: "status",
          header: "Status",
          value: "status",
          type: "status",
          states: {
            sending: { label: "Sending", tone: "running" },
            delivered: { label: "Delivered", tone: "ok" },
            scheduled: { label: "Scheduled", tone: "neutral" },
          },
        },
        { id: "sent", header: "Sent", value: "sent", type: "date" },
        { id: "opened", header: "Opened", value: "opened", type: p.bars ? "bar" : "number", format: { style: "percent" }, max: 0.6 },
        { id: "revenue", header: "Revenue", value: "revenue", type: "amount", format: { currency: "EUR", decimals: 0 } },
      ]}
    />
  ),
});
