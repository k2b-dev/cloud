import { Text } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(Text, {
  lead: "Words in one of four sizes, with a weight or a colour where the meaning needs it.",
  start: { text: "Order 1840 ships on Friday", type: "body", weight: "", tone: "", icon: "", muted: false, mono: false, link: false },
  options: [
    "text",
    { name: "type", values: { meta: "meta", row: "row", body: "body", lead: "lead" } },
    { name: "weight", values: { "": "normal", medium: "medium", strong: "strong" } },
    {
      name: "tone",
      values: { "": "none", ok: "ok", warn: "warn", bad: "bad", app: "app", ai: "ai", draft: "draft" },
    },
    "icon",
    "muted",
    "mono",
    { name: "link", label: "Link" },
  ],
  variants: {
    Body: {},
    Lead: { text: "Orders in December", type: "lead" },
    Meta: { text: "Changed today at 09:42", type: "meta", muted: true },
    Strong: { text: "Total 1,240.00 €", weight: "strong" },
    State: { text: "Payment overdue", tone: "bad", weight: "medium" },
    Link: { text: "Falk & Sons", link: true },
    "With icon": { text: "Delivery notes", icon: "folder" },
    Monospace: { text: "/projects/lake-house", mono: true },
  },
  height: 200,
  example: (p) => (
    <Text
      type={p.type}
      weight={p.weight || undefined}
      tone={p.tone || undefined}
      icon={p.icon}
      muted={p.muted}
      mono={p.mono}
      href={p.link ? "/customers/falk" : undefined}
    >
      {p.text}
    </Text>
  ),
});
